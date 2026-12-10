"use strict";
const express = require("express");
const { RequestError, asyncRoute } = require("../../errors");
const { requireRole } = require("../../auth");
const { optionalText } = require("../../validation");
const orders = require("../../services/orders");
const fulfilment = require("../../services/fulfilment");
const shipments = require("../../services/shipments");
const { audit, pageParams } = require("./util");

const adminOnly = requireRole(["admin"]);

function adminOrderRoutes(deps) {
  const db = deps.db;
  const router = express.Router();

  router.get("/orders", asyncRoute(async function (request, response) {
    const page = pageParams(request.query);
    const status = typeof request.query.status === "string" ? request.query.status : "";
    const search = typeof request.query.q === "string" ? request.query.q.trim().toLowerCase().slice(0, 100) : "";
    const rows = await db.many(
      `SELECT id, order_number, channel, status, payment_method, payment_status, customer_name, email, phone, total_paise,
              needs_attention, created_at, reservation_expires_at
       FROM orders
       WHERE ($1 = '' OR status = $1 OR ($1 = 'attention' AND needs_attention))
         AND ($2 = '' OR lower(order_number) = $2 OR email LIKE '%' || $2 || '%' OR phone LIKE '%' || $2 || '%' OR lower(customer_name) LIKE '%' || $2 || '%')
       ORDER BY needs_attention DESC, id DESC LIMIT $3 OFFSET $4`,
      [status, search, page.limit, page.offset]
    );
    response.json({ orders: rows });
  }));

  router.get("/orders/:orderNumber", asyncRoute(async function (request, response) {
    const order = await db.one("SELECT * FROM orders WHERE order_number = $1", [request.params.orderNumber]);
    if (!order) throw new RequestError("Order not found.", 404);
    const [items, events, payments, refunds, shipments] = await Promise.all([
      db.many("SELECT * FROM order_items WHERE order_id = $1 ORDER BY id", [order.id]),
      db.many("SELECT e.*, u.email AS actor_email FROM order_events e LEFT JOIN users u ON u.id = e.actor_user_id WHERE order_id = $1 ORDER BY e.id", [order.id]),
      db.many("SELECT * FROM payments WHERE order_id = $1 ORDER BY id", [order.id]),
      db.many("SELECT * FROM refunds WHERE order_id = $1 ORDER BY id", [order.id]),
      db.many("SELECT * FROM shipments WHERE order_id = $1 ORDER BY id", [order.id]),
    ]);
    response.json({
      order: order, items: items, events: events, payments: payments, refunds: refunds, shipments: shipments,
      allowedStatuses: fulfilment.transitions[order.status] || [],
      customerLink: orders.orderLink(deps.config, order.order_number),
    });
  }));

  router.post("/orders/:orderNumber/status", asyncRoute(async function (request, response) {
    const body = request.body || {};
    const updated = await fulfilment.changeStatus(deps, request.params.orderNumber, request.user, String(body.status || ""), {
      note: body.note, restock: body.restock === true,
    });
    response.json({ order: updated });
  }, "Could not change order status"));

  router.post("/orders/:orderNumber/cancel", asyncRoute(async function (request, response) {
    const order = await db.one("SELECT id FROM orders WHERE order_number = $1", [request.params.orderNumber]);
    if (!order) throw new RequestError("Order not found.", 404);
    const reason = optionalText(request.body && request.body.reason);
    if (!reason) throw new RequestError("Please give a reason for cancelling.");
    const active = await db.one("SELECT 1 FROM shipments WHERE order_id = $1 AND status NOT IN ('cancelled', 'failed')", [order.id]);
    if (active) throw new RequestError("Cancel the shipment first.", 409);
    const updated = await orders.cancelOrder(deps, order.id, {
      actorType: "admin", actorUserId: request.user.id, reason: reason, allowedStatuses: ["pending_payment", "confirmed", "processing"],
    });
    await audit(db, request, "order_cancelled", "order", updated.order_number, { reason: reason });
    response.json({ order: updated });
  }, "Could not cancel order"));

  router.post("/orders/:orderNumber/note", asyncRoute(async function (request, response) {
    const body = request.body || {};
    const row = await db.one(
      `UPDATE orders SET admin_note = $2, needs_attention = CASE WHEN $3 THEN false ELSE needs_attention END
       WHERE order_number = $1 RETURNING order_number, admin_note, needs_attention`,
      [request.params.orderNumber, optionalText(body.note).slice(0, 2000), body.resolved === true]
    );
    if (!row) throw new RequestError("Order not found.", 404);
    if (body.resolved === true) await audit(db, request, "attention_resolved", "order", row.order_number, {});
    response.json({ order: row });
  }));

  // Money: admins only.
  router.post("/orders/:orderNumber/bank-transfer/verify", adminOnly, asyncRoute(async function (request, response) {
    const body = request.body || {};
    await fulfilment.verifyBankTransfer(deps, request.params.orderNumber, request.user, { amountPaise: body.amountPaise, reference: body.reference });
    await audit(db, request, "bank_transfer_verified", "order", request.params.orderNumber, { amountPaise: body.amountPaise, reference: body.reference || "" });
    response.json({ success: true });
  }, "Could not verify bank transfer"));

  router.post("/orders/:orderNumber/bank-transfer/reject", adminOnly, asyncRoute(async function (request, response) {
    await fulfilment.rejectBankTransfer(deps, request.params.orderNumber, request.user, request.body && request.body.reason);
    await audit(db, request, "bank_transfer_rejected", "order", request.params.orderNumber, {});
    response.json({ success: true });
  }, "Could not reject bank transfer"));

  router.post("/orders/:orderNumber/refunds", adminOnly, asyncRoute(async function (request, response) {
    const body = request.body || {};
    const refund = await fulfilment.refund(deps, request.params.orderNumber, request.user, {
      amountPaise: body.amountPaise, reason: body.reason, reference: body.reference,
    });
    await audit(db, request, "refund_created", "order", request.params.orderNumber, { amountPaise: body.amountPaise, method: refund.method, status: refund.status });
    response.status(201).json({ refund: refund });
  }, "Could not refund"));

  router.post("/orders/:orderNumber/shipments", asyncRoute(async function (request, response) {
    const shipment = await shipments.createShipment(deps, request.params.orderNumber, request.user);
    await audit(db, request, "shipment_created", "order", request.params.orderNumber, { awb: shipment.awb });
    response.status(201).json({ shipment: shipment });
  }, "Could not create shipment"));

  router.post("/shipments/:id/cancel", asyncRoute(async function (request, response) {
    await shipments.cancelShipment(deps, Number(request.params.id), request.user);
    response.json({ success: true });
  }, "Could not cancel shipment"));

  router.get("/shipments/:id/events", asyncRoute(async function (request, response) {
    response.json({ events: await db.many("SELECT * FROM shipment_events WHERE shipment_id = $1 ORDER BY occurred_at", [Number(request.params.id)]) });
  }));

  // Mock provider only: simulate courier progress to test the flow end to end.
  router.post("/shipments/:id/simulate", asyncRoute(async function (request, response) {
    if (!deps.shipping.isMock) throw new RequestError("Simulation is only available with the mock shipping provider.", 409);
    const shipment = await db.one("SELECT * FROM shipments WHERE id = $1", [Number(request.params.id)]);
    if (!shipment) throw new RequestError("Shipment not found.", 404);
    const status = String((request.body && request.body.status) || "");
    if (!["pickup_scheduled", "in_transit", "out_for_delivery", "delivered", "rto", "failed"].includes(status)) throw new RequestError("Invalid status.");
    const outcome = await shipments.applyTrackingUpdate(deps, shipment, {
      status: status, events: [{ status: status, description: "Simulated: " + status.replace(/_/g, " "), location: "Mock hub", occurredAt: new Date().toISOString() }],
    });
    response.json(outcome);
  }, "Could not simulate shipment update"));

  return router;
}

module.exports = { adminOrderRoutes };
