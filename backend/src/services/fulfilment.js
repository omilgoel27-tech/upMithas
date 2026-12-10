"use strict";
const { RequestError } = require("../errors");
const inventory = require("./inventory");
const { addEvent, orderLines } = require("./orders");
const { optionalText } = require("../validation");

// Admin-driven order changes after checkout: bank-transfer verification,
// fulfilment status, COD collection, returns and refunds. Every change is
// recorded in order_events with the acting user.

// Allowed manual status changes.
const transitions = {
  confirmed: ["processing"],
  processing: ["shipped", "confirmed"],
  shipped: ["delivered"],
  delivered: ["returned"],
};

async function lockOrder(tx, orderNumber) {
  const order = await tx.one("SELECT * FROM orders WHERE order_number = $1 FOR UPDATE", [orderNumber]);
  if (!order) throw new RequestError("Order not found.", 404);
  return order;
}

// Customer reports a bank transfer with its UTR / reference number.
async function submitBankTransfer(deps, orderId, reference) {
  const utr = optionalText(reference).toUpperCase();
  if (!/^[A-Z0-9-]{6,40}$/.test(utr)) throw new RequestError("Please enter the transaction reference (UTR) shown by your bank.");
  return deps.db.transaction(async function (tx) {
    const order = await tx.one("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
    if (!order || order.payment_method !== "bank_transfer") throw new RequestError("Order not found.", 404);
    if (order.status !== "pending_payment") throw new RequestError("This order is not awaiting payment.", 409);
    const pending = await tx.one("SELECT id FROM payments WHERE order_id = $1 AND provider = 'bank_transfer' AND status = 'submitted'", [orderId]);
    if (pending) {
      await tx.query("UPDATE payments SET bank_reference = $2 WHERE id = $1", [pending.id, utr]);
    } else {
      await tx.query(
        "INSERT INTO payments (order_id, provider, status, amount_paise, bank_reference) VALUES ($1, 'bank_transfer', 'submitted', $2, $3)",
        [orderId, order.total_paise, utr]
      );
    }
    await addEvent(tx, orderId, "bank_transfer_submitted", { actorType: "customer", actorUserId: order.user_id, data: { reference: utr } });
    if (deps.notify) await deps.notify(tx, orderId, "needs_attention", "A customer reported a bank transfer (reference " + utr + "). Check your bank account and verify it.");
  });
}

// Admin confirms the money arrived: the order is confirmed and stock committed.
async function verifyBankTransfer(deps, orderNumber, actor, details) {
  return deps.db.transaction(async function (tx) {
    const order = await lockOrder(tx, orderNumber);
    if (order.payment_method !== "bank_transfer") throw new RequestError("This order is not paid by bank transfer.", 409);
    const amount = details.amountPaise;
    if (!Number.isInteger(amount) || amount !== order.total_paise) {
      throw new RequestError("The received amount must equal the order total (₹" + order.total_paise / 100 + "). Record partial payments outside the shop.");
    }
    const reference = optionalText(details.reference).toUpperCase();
    let payment = await tx.one("SELECT * FROM payments WHERE order_id = $1 AND provider = 'bank_transfer' AND status = 'submitted' FOR UPDATE", [order.id]);
    if (!payment) {
      if (!reference) throw new RequestError("Enter the bank reference (UTR) of the transfer.");
      payment = await tx.one(
        "INSERT INTO payments (order_id, provider, status, amount_paise, bank_reference) VALUES ($1, 'bank_transfer', 'submitted', $2, $3) RETURNING *",
        [order.id, amount, reference]
      );
    }
    await tx.query(
      "UPDATE payments SET status = 'verified', verified_by = $2, verified_at = now(), bank_reference = COALESCE(NULLIF($3, ''), bank_reference) WHERE id = $1",
      [payment.id, actor.id, reference]
    );
    const lines = await orderLines(tx, order.id);
    if (order.status === "pending_payment" && order.stock_state === "reserved") {
      await inventory.commitReserved(tx, lines, { orderId: order.id, actorUserId: actor.id });
    } else if (order.status === "cancelled" && order.stock_state === "released") {
      await inventory.commitDirect(tx, lines, { orderId: order.id, actorUserId: actor.id });
    } else {
      throw new RequestError("This order is not awaiting payment.", 409);
    }
    await tx.query(
      `UPDATE orders SET status = 'confirmed', payment_status = 'paid', stock_state = 'committed', amount_paid_paise = $2,
              reservation_expires_at = NULL, confirmed_at = now(), cancelled_at = NULL, cancel_reason = ''
       WHERE id = $1`,
      [order.id, amount]
    );
    await addEvent(tx, order.id, "bank_transfer_verified", { from: order.status, to: "confirmed", actorType: "admin", actorUserId: actor.id, data: { reference: reference || payment.bank_reference } });
    if (deps.notify) await deps.notify(tx, order.id, "confirmed");
  });
}

async function rejectBankTransfer(deps, orderNumber, actor, reason) {
  return deps.db.transaction(async function (tx) {
    const order = await lockOrder(tx, orderNumber);
    const payment = await tx.one("SELECT id FROM payments WHERE order_id = $1 AND provider = 'bank_transfer' AND status = 'submitted' FOR UPDATE", [order.id]);
    if (!payment) throw new RequestError("There is no reported bank transfer to reject.", 409);
    await tx.query("UPDATE payments SET status = 'rejected', verified_by = $2, verified_at = now(), error_description = $3 WHERE id = $1", [payment.id, actor.id, optionalText(reason).slice(0, 500)]);
    await addEvent(tx, order.id, "bank_transfer_rejected", { actorType: "admin", actorUserId: actor.id, data: { reason: optionalText(reason) } });
  });
}

// Moves an order through fulfilment. Delivering a COD order records the cash
// as collected. Returning a delivered order can put the stock back.
async function changeStatus(deps, orderNumber, actor, nextStatus, options) {
  options = options || {};
  return deps.db.transaction(async function (tx) {
    const order = await lockOrder(tx, orderNumber);
    const allowed = transitions[order.status] || [];
    if (!allowed.includes(nextStatus)) {
      throw new RequestError("Cannot change an order from " + order.status.replace(/_/g, " ") + " to " + nextStatus.replace(/_/g, " ") + ".", 409);
    }
    const sets = ["status = $2"];
    if (nextStatus === "shipped") sets.push("shipped_at = now()");
    if (nextStatus === "delivered") sets.push("delivered_at = now()");
    if (nextStatus === "delivered" && order.payment_method === "cod" && order.payment_status === "cod_pending") {
      sets.push("payment_status = 'paid'", "amount_paid_paise = total_paise");
      await tx.query("UPDATE payments SET status = 'collected', verified_by = $2, verified_at = now() WHERE order_id = $1 AND provider = 'cod'", [order.id, actor ? actor.id : null]);
    }
    if (nextStatus === "returned") {
      if (options.restock) {
        await inventory.restock(tx, await orderLines(tx, order.id), "return", { orderId: order.id, actorUserId: actor && actor.id, note: "Returned" });
        sets.push("stock_state = 'returned'");
      }
      if (order.amount_paid_paise > order.amount_refunded_paise) sets.push("payment_status = 'refund_pending'", "needs_attention = true");
    }
    await tx.query("UPDATE orders SET " + sets.join(", ") + " WHERE id = $1", [order.id, nextStatus]);
    await addEvent(tx, order.id, "status_changed", {
      from: order.status, to: nextStatus, actorType: actor ? "admin" : "system", actorUserId: actor && actor.id,
      data: { note: optionalText(options.note).slice(0, 500), restock: Boolean(options.restock) },
    });
    if (nextStatus === "shipped" && deps.notify && !options.silent) await deps.notify(tx, order.id, "shipped");
    return tx.one("SELECT * FROM orders WHERE id = $1", [order.id]);
  });
}

// Refunds part or all of what was paid. Razorpay payments are refunded through
// Razorpay; COD and bank transfers are refunded outside the shop and recorded
// here with their reference.
async function refund(deps, orderNumber, actor, details) {
  const amount = details.amountPaise;
  if (!Number.isInteger(amount) || amount <= 0) throw new RequestError("Enter the refund amount in paise.");
  const reason = optionalText(details.reason).slice(0, 500);

  // Step 1: validate and record a pending refund (locks the order).
  const pending = await deps.db.transaction(async function (tx) {
    const order = await lockOrder(tx, orderNumber);
    const outstanding = (await tx.one("SELECT COALESCE(sum(amount_paise), 0)::bigint AS n FROM refunds WHERE order_id = $1 AND status = 'pending'", [order.id])).n;
    const refundable = order.amount_paid_paise - order.amount_refunded_paise - outstanding;
    if (amount > refundable) throw new RequestError("At most ₹" + refundable / 100 + " can be refunded on this order.", 409);
    const payment = await tx.one(
      "SELECT * FROM payments WHERE order_id = $1 AND status IN ('captured', 'verified', 'collected') ORDER BY id LIMIT 1",
      [order.id]
    );
    if (!payment) throw new RequestError("No payment has been received for this order.", 409);
    const method = payment.provider === "razorpay" ? "razorpay" : "manual";
    const manualReference = optionalText(details.reference).slice(0, 100);
    if (method === "manual" && !manualReference) throw new RequestError("Enter the reference of the refund you made (for example the UTR).");
    const row = await tx.one(
      `INSERT INTO refunds (order_id, payment_id, amount_paise, method, status, reason, manual_reference, created_by, processed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [order.id, payment.id, amount, method, method === "manual" ? "processed" : "pending", reason, manualReference, actor.id, method === "manual" ? new Date() : null]
    );
    if (method === "manual") await applyProcessedRefund(deps, tx, order.id, amount, actor);
    return { refund: row, payment: payment, order: order };
  });
  if (pending.refund.method === "manual") return pending.refund;

  // Step 2: ask Razorpay (outside the transaction), then record the result.
  if (!deps.razorpay) throw new RequestError("Razorpay is not configured, so this refund cannot be sent.", 503);
  let providerRefund;
  try {
    providerRefund = await deps.razorpay.client.payments.refund(pending.payment.razorpay_payment_id, {
      amount: amount, notes: { order_number: orderNumber, refund_id: String(pending.refund.id) },
    });
  } catch (error) {
    await deps.db.query("UPDATE refunds SET status = 'failed' WHERE id = $1", [pending.refund.id]);
    const description = error && error.error && error.error.description ? error.error.description : "Razorpay refused the refund.";
    throw new RequestError("Refund failed: " + description, 502);
  }
  return deps.db.transaction(async function (tx) {
    const processed = providerRefund.status === "processed";
    const row = await tx.one(
      "UPDATE refunds SET razorpay_refund_id = $2, status = $3, processed_at = CASE WHEN $3 = 'processed' THEN now() END WHERE id = $1 RETURNING *",
      [pending.refund.id, providerRefund.id, processed ? "processed" : "pending"]
    );
    if (processed) await applyProcessedRefund(deps, tx, pending.order.id, amount, actor);
    return row;
  });
}

async function applyProcessedRefund(deps, tx, orderId, amount, actor) {
  const order = await tx.one(
    `UPDATE orders SET amount_refunded_paise = amount_refunded_paise + $2,
            payment_status = CASE WHEN amount_refunded_paise + $2 >= amount_paid_paise THEN 'refunded' ELSE 'partially_refunded' END,
            needs_attention = CASE WHEN amount_refunded_paise + $2 >= amount_paid_paise THEN false ELSE needs_attention END
     WHERE id = $1 RETURNING *`,
    [orderId, amount]
  );
  await addEvent(tx, orderId, "refund_processed", { actorType: actor ? "admin" : "webhook", actorUserId: actor && actor.id, data: { amountPaise: amount } });
  if (deps.notify) await deps.notify(tx, orderId, "refunded", amount);
  return order;
}

// Razorpay refund webhooks (refund.processed / refund.failed).
function refundWebhookHandlers(deps) {
  async function update(payload, status) {
    const entity = payload.refund && payload.refund.entity;
    if (!entity || !entity.id) return "ignored";
    return deps.db.transaction(async function (tx) {
      const row = await tx.one("SELECT * FROM refunds WHERE razorpay_refund_id = $1 FOR UPDATE", [entity.id]);
      if (!row) return "not_found";
      if (row.status !== "pending") return "already_" + row.status;
      await tx.query("UPDATE refunds SET status = $2, processed_at = CASE WHEN $2 = 'processed' THEN now() END WHERE id = $1", [row.id, status]);
      if (status === "processed") await applyProcessedRefund(deps, tx, row.order_id, row.amount_paise, null);
      else await tx.query("UPDATE orders SET needs_attention = true WHERE id = $1", [row.order_id]);
      return status;
    });
  }
  return {
    "refund.processed": function (payload) { return update(payload, "processed"); },
    "refund.failed": function (payload) { return update(payload, "failed"); },
  };
}

module.exports = { submitBankTransfer, verifyBankTransfer, rejectBankTransfer, changeStatus, refund, refundWebhookHandlers, transitions };
