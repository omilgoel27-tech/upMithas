"use strict";
const crypto = require("node:crypto");
const { RequestError } = require("../errors");
const { addEvent } = require("./orders");
const fulfilment = require("./fulfilment");
const { isAdvance } = require("./shipping/status");

// Creates a courier shipment for a confirmed order (staff action). The order
// moves to "processing"; it becomes "shipped" when the courier picks it up.
async function createShipment(deps, orderNumber, actor) {
  const order = await deps.db.one("SELECT * FROM orders WHERE order_number = $1", [orderNumber]);
  if (!order) throw new RequestError("Order not found.", 404);
  if (!["confirmed", "processing"].includes(order.status)) throw new RequestError("Only confirmed orders can be shipped.", 409);
  const active = await deps.db.one("SELECT id FROM shipments WHERE order_id = $1 AND status NOT IN ('cancelled', 'failed')", [order.id]);
  if (active) throw new RequestError("This order already has an active shipment.", 409);

  const items = await deps.db.many("SELECT * FROM order_items WHERE order_id = $1 ORDER BY id", [order.id]);
  const shipping = await deps.settings.get("shipping");
  const weightGrams = items.reduce(function (sum, item) { return sum + item.weight_grams * item.quantity; }, 0) + shipping.packagingWeightGrams;
  if (!deps.shipping.isMock && (!shipping.packageLengthCm || !shipping.packageBreadthCm || !shipping.packageHeightCm)) {
    throw new RequestError("Set the package dimensions in business settings first.", 409);
  }
  const isCod = order.payment_method === "cod" && order.payment_status === "cod_pending";

  let result;
  try {
    result = await deps.shipping.createShipment({
      orderNumber: order.order_number,
      orderDate: order.created_at,
      shippingAddress: order.shipping_address,
      billingAddress: order.billing_address,
      items: items.map(function (item) {
        return { name: item.product_name + " (" + item.variant_label + ")", sku: item.sku, quantity: item.quantity, unitPricePaise: item.unit_price_paise, hsnCode: item.hsn_code };
      }),
      cod: isCod,
      collectPaise: order.total_paise,
      weightGrams: weightGrams,
      package: { lengthCm: shipping.packageLengthCm, breadthCm: shipping.packageBreadthCm, heightCm: shipping.packageHeightCm },
    });
  } catch (error) {
    await deps.db.query(
      "INSERT INTO shipments (order_id, provider, status, weight_grams, error) VALUES ($1, $2, 'failed', $3, $4)",
      [order.id, deps.shipping.name, weightGrams, String(error.message).slice(0, 500)]
    );
    deps.logger && deps.logger.error({ err: error, order: orderNumber }, "Shipment creation failed");
    throw new RequestError("The courier could not create the shipment: " + error.message, 502);
  }

  const shipment = await deps.db.transaction(async function (tx) {
    const row = await tx.one(
      `INSERT INTO shipments (order_id, provider, status, provider_order_id, provider_shipment_id, awb, courier_name, tracking_url, label_url, weight_grams)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [order.id, deps.shipping.name, result.status || "awb_assigned", result.providerOrderId, result.providerShipmentId, result.awb,
        result.courierName, result.trackingUrl, result.labelUrl, weightGrams]
    );
    await addEvent(tx, order.id, "shipment_created", { actorType: "admin", actorUserId: actor && actor.id, data: { awb: result.awb, courier: result.courierName, provider: deps.shipping.name } });
    return row;
  });
  if (order.status === "confirmed") await fulfilment.changeStatus(deps, orderNumber, actor, "processing", { note: "Shipment created" });
  return shipment;
}

async function cancelShipment(deps, shipmentId, actor) {
  const shipment = await deps.db.one("SELECT * FROM shipments WHERE id = $1", [shipmentId]);
  if (!shipment) throw new RequestError("Shipment not found.", 404);
  if (!["created", "awb_assigned", "pickup_scheduled"].includes(shipment.status)) {
    throw new RequestError("Shipments can only be cancelled before the courier picks them up.", 409);
  }
  await deps.shipping.cancelShipment(shipment);
  await deps.db.transaction(async function (tx) {
    await tx.query("UPDATE shipments SET status = 'cancelled' WHERE id = $1", [shipment.id]);
    await addEvent(tx, shipment.order_id, "shipment_cancelled", { actorType: "admin", actorUserId: actor && actor.id, data: { awb: shipment.awb } });
  });
}

// Applies a tracking update (webhook, polling or the mock simulator). Records
// new events once, moves the shipment forward only, and updates the order:
// picked up -> shipped, delivered -> delivered, RTO/failure -> needs attention.
async function applyTrackingUpdate(deps, shipment, update) {
  const events = update.events || [];
  const changed = await deps.db.transaction(async function (tx) {
    const current = await tx.one("SELECT * FROM shipments WHERE id = $1 FOR UPDATE", [shipment.id]);
    for (const event of events) {
      const occurredAt = event.occurredAt && !isNaN(new Date(event.occurredAt)) ? new Date(event.occurredAt) : new Date();
      const key = crypto.createHash("sha256").update([event.status, event.description, event.location, occurredAt.toISOString()].join("|")).digest("hex").slice(0, 32);
      await tx.query(
        `INSERT INTO shipment_events (shipment_id, status, description, location, occurred_at, dedupe_key)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (shipment_id, dedupe_key) DO NOTHING`,
        [current.id, String(event.status).slice(0, 100), String(event.description).slice(0, 500), String(event.location).slice(0, 200), occurredAt, key]
      );
    }
    if (update.trackingUrl && !current.tracking_url) await tx.query("UPDATE shipments SET tracking_url = $2 WHERE id = $1", [current.id, update.trackingUrl]);
    if (!isAdvance(current.status, update.status)) return null;
    await tx.query("UPDATE shipments SET status = $2 WHERE id = $1", [current.id, update.status]);
    if (update.status === "rto" || update.status === "failed") {
      await tx.query("UPDATE orders SET needs_attention = true WHERE id = $1", [current.order_id]);
      await addEvent(tx, current.order_id, "shipment_" + update.status, { actorType: "webhook", data: { awb: current.awb } });
      if (deps.notify) await deps.notify(tx, current.order_id, "needs_attention", "Shipment " + current.awb + " is " + (update.status === "rto" ? "being returned to you (RTO)" : "reported as failed") + ".");
    }
    return { from: current.status, to: update.status, orderId: current.order_id };
  });
  if (!changed) return { changed: false };

  // Order status follows the shipment (each step is a separate transaction).
  const order = await deps.db.one("SELECT order_number, status FROM orders WHERE id = $1", [changed.orderId]);
  const inTransit = ["in_transit", "out_for_delivery", "delivered"].includes(changed.to);
  if (inTransit && order.status === "confirmed") await fulfilment.changeStatus(deps, order.order_number, null, "processing", { note: "Courier update" });
  if (inTransit && ["confirmed", "processing"].includes(order.status)) await fulfilment.changeStatus(deps, order.order_number, null, "shipped", { note: "Picked up by courier" });
  if (changed.to === "delivered") {
    const latest = await deps.db.one("SELECT status FROM orders WHERE id = $1", [changed.orderId]);
    if (latest.status === "shipped") await fulfilment.changeStatus(deps, order.order_number, null, "delivered", { note: "Delivered by courier" });
  }
  return { changed: true, from: changed.from, to: changed.to };
}

// Polls tracking for active shipments (backup for missed webhooks).
async function refreshTracking(deps) {
  if (deps.shipping.isMock) return { checked: 0 };
  const active = await deps.db.many(
    `SELECT * FROM shipments WHERE awb IS NOT NULL AND status IN ('awb_assigned', 'pickup_scheduled', 'in_transit', 'out_for_delivery')
       AND updated_at < now() - interval '2 hours' ORDER BY updated_at LIMIT 50`
  );
  let changed = 0;
  for (const shipment of active) {
    try {
      const update = await deps.shipping.getTracking(shipment);
      const outcome = await applyTrackingUpdate(deps, shipment, update);
      if (outcome.changed) changed += 1;
      else await deps.db.query("UPDATE shipments SET updated_at = now() WHERE id = $1", [shipment.id]);
    } catch (error) {
      deps.logger && deps.logger.warn({ err: error, awb: shipment.awb }, "Tracking refresh failed");
    }
  }
  return { checked: active.length, changed: changed };
}

module.exports = { createShipment, cancelShipment, applyTrackingUpdate, refreshTracking };
