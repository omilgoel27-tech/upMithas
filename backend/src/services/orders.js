"use strict";
const crypto = require("node:crypto");
const { RequestError } = require("../errors");
const inventory = require("./inventory");
const { priceCartLines, includedTaxPaise } = require("./catalog");

// Order lifecycle
//   razorpay:       pending_payment (stock reserved) -> confirmed (stock committed) -> processing -> shipped -> delivered
//                   pending_payment -> cancelled (payment window expired or cancelled; reservation released)
//   cod:            confirmed (stock committed, payment cod_pending) -> ... -> delivered (cod collected -> paid)
//   bank_transfer:  pending_payment (stock reserved; admin verifies transfer) -> confirmed -> ...
//   cancelled after stock was committed puts the stock back; paid orders become refund_pending.

// Queues order emails inside the current transaction (no-op if not wired).
async function notify(deps, tx, orderId, kind, message) {
  if (deps.notify) await deps.notify(tx, orderId, kind, message);
}

async function addEvent(tx, orderId, event, details) {
  details = details || {};
  await tx.query(
    `INSERT INTO order_events (order_id, event, from_status, to_status, actor_type, actor_user_id, data)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [orderId, event, details.from || null, details.to || null, details.actorType || "system", details.actorUserId || null, details.data || {}]
  );
}

async function orderLines(tx, orderId) {
  return (await tx.many("SELECT variant_id, quantity FROM order_items WHERE order_id = $1", [orderId])).map(function (row) {
    return { variantId: row.variant_id, quantity: row.quantity };
  });
}

function shippingFeeFor(subtotalPaise, checkoutSettings) {
  const threshold = checkoutSettings.freeShippingThresholdPaise;
  if (threshold > 0 && subtotalPaise >= threshold) return 0;
  return checkoutSettings.shippingFeePaise;
}

// Quote for the checkout page: totals and which payment methods are allowed.
async function quoteCheckout(executor, settings, items, options) {
  const checkout = await settings.get("checkout", executor);
  const lines = await priceCartLines(executor, items);
  const subtotalPaise = lines.reduce(function (sum, line) { return sum + line.lineTotalPaise; }, 0);
  const shippingPaise = shippingFeeFor(subtotalPaise, checkout);
  const codReasons = [];
  if (!checkout.codEnabled) codReasons.push("Cash on delivery is not available at the moment.");
  if (lines.some(function (line) { return !line.codAllowed; })) codReasons.push("Some items in your cart cannot be paid for on delivery.");
  const codTotal = subtotalPaise + shippingPaise + checkout.codFeePaise;
  if (checkout.codMinOrderPaise > 0 && codTotal < checkout.codMinOrderPaise) {
    codReasons.push("Cash on delivery needs an order of at least ₹" + checkout.codMinOrderPaise / 100 + ".");
  }
  if (checkout.codMaxOrderPaise > 0 && codTotal > checkout.codMaxOrderPaise) {
    codReasons.push("Cash on delivery is available for orders up to ₹" + checkout.codMaxOrderPaise / 100 + ".");
  }
  if (options && options.codServiceable === false) codReasons.push("Cash on delivery is not available for this PIN code.");
  return {
    lines: lines,
    subtotalPaise: subtotalPaise,
    shippingPaise: shippingPaise,
    codFeePaise: checkout.codFeePaise,
    taxPaise: includedTaxPaise(lines),
    codAvailable: codReasons.length === 0,
    codUnavailableReason: codReasons[0] || "",
    paymentWindowMinutes: checkout.paymentWindowMinutes,
    pricesIncludeGst: checkout.pricesIncludeGst,
  };
}

async function nextNumber(tx, sequence, prefix) {
  const row = await tx.one("SELECT nextval($1::regclass) AS n", [sequence]);
  return prefix + String(row.n).padStart(6, "0");
}

// Creates a retail order. For Razorpay the stock is reserved and a Razorpay
// order is created; for COD the stock is committed immediately.
async function createRetailOrder(deps, input) {
  const db = deps.db;
  const paymentMethod = input.paymentMethod || "razorpay";
  if (!["razorpay", "cod"].includes(paymentMethod)) throw new RequestError("Please choose a valid payment method.");
  // Fail fast on an invalid cart before contacting any provider.
  await priceCartLines(db, input.items);
  if (paymentMethod === "razorpay" && !deps.razorpay) {
    throw new RequestError("Online payment is not configured yet.", 503);
  }

  let serviceability = null;
  if (deps.shipping) {
    serviceability = await deps.shipping.checkServiceability({
      deliveryPostalCode: input.deliveryAddress.postalCode,
      cod: paymentMethod === "cod",
    });
    if (!serviceability.serviceable) {
      throw new RequestError("Sorry, we cannot deliver to PIN code " + input.deliveryAddress.postalCode + " yet.", 422);
    }
  }

  const created = await db.transaction(async function (tx) {
    const quote = await quoteCheckout(tx, deps.settings, input.items, {
      codServiceable: serviceability ? serviceability.codAvailable : undefined,
    });
    if (paymentMethod === "cod" && !quote.codAvailable) throw new RequestError(quote.codUnavailableReason, 422);
    const codFeePaise = paymentMethod === "cod" ? quote.codFeePaise : 0;
    const totalPaise = quote.subtotalPaise + quote.shippingPaise + codFeePaise;
    const orderNumber = await nextNumber(tx, "order_number_seq", "UPM");
    const isCod = paymentMethod === "cod";
    const order = await tx.one(
      `INSERT INTO orders (
         order_number, user_id, channel, status, payment_method, payment_status, stock_state, reservation_expires_at,
         customer_name, email, phone, shipping_address, billing_address,
         subtotal_paise, shipping_paise, cod_fee_paise, tax_paise, total_paise, customer_note, confirmed_at)
       VALUES ($1, $2, 'retail', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       RETURNING *`,
      [
        orderNumber,
        input.user ? input.user.id : null,
        isCod ? "confirmed" : "pending_payment",
        paymentMethod,
        isCod ? "cod_pending" : "pending",
        isCod ? "committed" : "reserved",
        isCod ? null : new Date(Date.now() + quote.paymentWindowMinutes * 60 * 1000),
        input.deliveryAddress.name,
        input.deliveryAddress.email,
        input.deliveryAddress.phone,
        input.deliveryAddress,
        input.billingAddress,
        quote.subtotalPaise,
        quote.shippingPaise,
        codFeePaise,
        quote.taxPaise,
        totalPaise,
        input.customerNote || "",
        isCod ? new Date() : null,
      ]
    );
    for (const line of quote.lines) {
      await tx.query(
        `INSERT INTO order_items (order_id, variant_id, sku, product_name, variant_label, hsn_code, gst_rate_bp,
                                  weight_grams, unit_price_paise, quantity, line_total_paise)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [order.id, line.variantId, line.sku, line.productName, line.variantLabel, line.hsnCode, line.gstRateBp,
          line.weightGrams, line.unitPricePaise, line.quantity, line.lineTotalPaise]
      );
    }
    const context = { orderId: order.id, actorUserId: input.user ? input.user.id : null };
    if (isCod) {
      await inventory.commitDirect(tx, quote.lines, context);
      await tx.query(
        "INSERT INTO payments (order_id, provider, status, amount_paise) VALUES ($1, 'cod', 'created', $2)",
        [order.id, totalPaise]
      );
    } else {
      await inventory.reserve(tx, quote.lines, context);
    }
    await addEvent(tx, order.id, "order_placed", {
      to: order.status,
      actorType: "customer",
      actorUserId: context.actorUserId,
      data: { paymentMethod: paymentMethod },
    });
    if (isCod) await notify(deps, tx, order.id, "confirmed");
    return order;
  });

  if (paymentMethod === "cod") return { order: created };

  // Create the Razorpay order after the stock is safely reserved. If Razorpay
  // fails, cancel our order so the stock is released immediately.
  let providerOrder;
  try {
    providerOrder = await deps.razorpay.client.orders.create({
      amount: created.total_paise,
      currency: "INR",
      receipt: created.order_number,
      notes: { order_number: created.order_number },
    });
  } catch (error) {
    await cancelOrder(deps, created.id, { actorType: "system", reason: "Payment could not be started", allowedStatuses: ["pending_payment"] });
    const wrapped = new Error("Razorpay order creation failed: " + (error && (error.message || (error.error && error.error.description))));
    wrapped.status = 502;
    wrapped.publicMessage = "Could not start payment. Please try again.";
    throw wrapped;
  }
  await db.query(
    "INSERT INTO payments (order_id, provider, status, amount_paise, razorpay_order_id) VALUES ($1, 'razorpay', 'created', $2, $3)",
    [created.id, created.total_paise, providerOrder.id]
  );
  return { order: created, razorpayOrderId: providerOrder.id };
}

// Records a captured Razorpay payment (from the checkout callback, a webhook or
// reconciliation). Idempotent. Returns what happened.
async function recordRazorpayCapture(deps, details) {
  return deps.db.transaction(async function (tx) {
    const payment = await tx.one("SELECT * FROM payments WHERE razorpay_order_id = $1 FOR UPDATE", [details.razorpayOrderId]);
    if (!payment) return { result: "not_found" };
    const order = await tx.one("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [payment.order_id]);
    const actor = { actorType: details.source === "webhook" ? "webhook" : details.source === "checkout" ? "customer" : "system" };

    if (payment.status === "captured") {
      if (payment.razorpay_payment_id === details.razorpayPaymentId) return { result: "already_paid", order: order };
      // A second successful payment for the same order: flag for refund.
      await tx.query("UPDATE orders SET needs_attention = true WHERE id = $1", [order.id]);
      await addEvent(tx, order.id, "duplicate_payment", Object.assign({ data: { razorpayPaymentId: details.razorpayPaymentId } }, actor));
      await notify(deps, tx, order.id, "needs_attention", "A second payment was received for this order and should be refunded.");
      return { result: "duplicate", order: order };
    }

    await tx.query(
      `UPDATE payments SET status = 'captured', razorpay_payment_id = $2, method = $3, error_code = '', error_description = ''
       WHERE id = $1`,
      [payment.id, details.razorpayPaymentId, details.method || ""]
    );
    const lines = await orderLines(tx, order.id);
    const context = { orderId: order.id };

    if (order.status === "pending_payment" && order.stock_state === "reserved") {
      await inventory.commitReserved(tx, lines, context);
      await tx.query(
        `UPDATE orders SET status = 'confirmed', payment_status = 'paid', stock_state = 'committed',
                reservation_expires_at = NULL, amount_paid_paise = $2, confirmed_at = now()
         WHERE id = $1`,
        [order.id, payment.amount_paise]
      );
      await addEvent(tx, order.id, "payment_captured", Object.assign({ from: order.status, to: "confirmed", data: { razorpayPaymentId: details.razorpayPaymentId } }, actor));
      await notify(deps, tx, order.id, "confirmed");
      return { result: "paid", order: order };
    }

    // Paid after the order was cancelled (usually the payment window expired).
    if (order.status === "cancelled" && order.stock_state === "released") {
      await tx.query("SAVEPOINT late_payment");
      try {
        await inventory.commitDirect(tx, lines, context);
        await tx.query(
          `UPDATE orders SET status = 'confirmed', payment_status = 'paid', stock_state = 'committed', cancel_reason = '',
                  cancelled_at = NULL, amount_paid_paise = $2, confirmed_at = now()
           WHERE id = $1`,
          [order.id, payment.amount_paise]
        );
        await addEvent(tx, order.id, "late_payment_confirmed", Object.assign({ from: "cancelled", to: "confirmed", data: { razorpayPaymentId: details.razorpayPaymentId } }, actor));
        await notify(deps, tx, order.id, "confirmed");
        return { result: "late_confirmed", order: order };
      } catch (error) {
        if (error.code !== "OUT_OF_STOCK") throw error;
        await tx.query("ROLLBACK TO SAVEPOINT late_payment");
      }
    }

    // Money received but the order cannot be fulfilled as-is: admin must refund.
    await tx.query(
      `UPDATE orders SET payment_status = 'refund_pending', amount_paid_paise = $2, needs_attention = true WHERE id = $1`,
      [order.id, payment.amount_paise]
    );
    await addEvent(tx, order.id, "payment_needs_review", Object.assign({ data: { razorpayPaymentId: details.razorpayPaymentId, orderStatus: order.status } }, actor));
    await notify(deps, tx, order.id, "needs_attention", "A payment was received but the order could not be confirmed (usually out of stock after the payment window ended). Refund or fulfil it.");
    return { result: "needs_review", order: order };
  });
}

// Records a failed Razorpay payment attempt. The order stays payable until
// its payment window ends (Razorpay lets the customer retry).
async function recordRazorpayFailure(deps, details) {
  return deps.db.transaction(async function (tx) {
    const payment = await tx.one("SELECT * FROM payments WHERE razorpay_order_id = $1 FOR UPDATE", [details.razorpayOrderId]);
    if (!payment) return { result: "not_found" };
    if (payment.status === "captured") return { result: "ignored" };
    await tx.query(
      "UPDATE payments SET status = 'failed', error_code = $2, error_description = $3 WHERE id = $1",
      [payment.id, String(details.errorCode || "").slice(0, 100), String(details.errorDescription || "").slice(0, 500)]
    );
    await addEvent(tx, payment.order_id, "payment_failed", {
      actorType: details.source === "webhook" ? "webhook" : "customer",
      data: { razorpayPaymentId: details.razorpayPaymentId || "", errorCode: details.errorCode || "" },
    });
    return { result: "recorded" };
  });
}

// Cancels an order and returns its stock. Paid orders become refund_pending.
async function cancelOrder(deps, orderId, options) {
  return deps.db.transaction(async function (tx) {
    const order = await tx.one("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
    if (!order) throw new RequestError("Order not found.", 404);
    const allowed = options.allowedStatuses || ["pending_payment", "confirmed", "processing"];
    if (!allowed.includes(order.status)) {
      throw new RequestError("This order can no longer be cancelled (status: " + order.status.replace(/_/g, " ") + ").", 409);
    }
    const lines = await orderLines(tx, order.id);
    const context = { orderId: order.id, actorUserId: options.actorUserId || null, note: options.reason || "" };
    let stockState = order.stock_state;
    if (order.stock_state === "reserved") {
      await inventory.release(tx, lines, context);
      stockState = "released";
    } else if (order.stock_state === "committed") {
      await inventory.restock(tx, lines, "cancel", context);
      stockState = "released";
    }
    let paymentStatus = order.payment_status;
    let needsAttention = order.needs_attention;
    if (order.payment_status === "paid") {
      paymentStatus = "refund_pending";
      needsAttention = true;
    } else if (["pending", "cod_pending", "failed"].includes(order.payment_status)) {
      paymentStatus = "voided";
    }
    await tx.query(
      `UPDATE orders SET status = 'cancelled', stock_state = $2, payment_status = $3, needs_attention = $4,
              cancel_reason = $5, cancelled_at = now(), reservation_expires_at = NULL
       WHERE id = $1`,
      [order.id, stockState, paymentStatus, needsAttention, (options.reason || "").slice(0, 500)]
    );
    await addEvent(tx, order.id, "order_cancelled", {
      from: order.status, to: "cancelled", actorType: options.actorType, actorUserId: options.actorUserId, data: { reason: options.reason || "" },
    });
    // Unpaid online orders that simply timed out don't need an email.
    if (order.status !== "pending_payment" || order.payment_method === "bank_transfer") await notify(deps, tx, order.id, "cancelled");
    if (paymentStatus === "refund_pending") await notify(deps, tx, order.id, "needs_attention", "A paid order was cancelled and must be refunded.");
    return Object.assign({}, order, { status: "cancelled", payment_status: paymentStatus });
  });
}

// Cancels unpaid orders whose payment window has ended. Before cancelling a
// Razorpay order it asks Razorpay whether a payment was captured (in case the
// browser callback and webhook were both missed).
async function expireUnpaidOrders(deps) {
  const due = await deps.db.many(
    `SELECT o.id, o.payment_method, p.razorpay_order_id
     FROM orders o LEFT JOIN payments p ON p.order_id = o.id AND p.provider = 'razorpay'
     WHERE o.status = 'pending_payment' AND o.stock_state = 'reserved' AND o.reservation_expires_at < now()
       -- A reported bank transfer waits for an admin, however long it takes.
       AND NOT EXISTS (SELECT 1 FROM payments bt WHERE bt.order_id = o.id AND bt.provider = 'bank_transfer' AND bt.status = 'submitted')
     ORDER BY o.reservation_expires_at LIMIT 100`
  );
  const summary = { cancelled: 0, reconciled: 0, skipped: 0 };
  for (const row of due) {
    if (row.razorpay_order_id && deps.razorpay) {
      let payments;
      try {
        payments = await deps.razorpay.client.orders.fetchPayments(row.razorpay_order_id);
      } catch (error) {
        deps.logger && deps.logger.warn({ err: error, orderId: row.id }, "Could not check Razorpay before expiring order");
        summary.skipped += 1;
        continue;
      }
      const captured = (payments.items || []).find(function (item) { return item.status === "captured"; });
      if (captured) {
        await recordRazorpayCapture(deps, {
          razorpayOrderId: row.razorpay_order_id, razorpayPaymentId: captured.id, method: captured.method, source: "reconciliation",
        });
        summary.reconciled += 1;
        continue;
      }
    }
    try {
      await cancelOrder(deps, row.id, { actorType: "system", reason: "Payment not received in time", allowedStatuses: ["pending_payment"] });
      summary.cancelled += 1;
    } catch (error) {
      if (!(error instanceof RequestError)) throw error;
    }
  }
  return summary;
}

// Order details safe to show the customer who placed it.
async function customerOrderView(executor, order) {
  const items = await executor.many(
    `SELECT sku, product_name, variant_label, unit_price_paise, quantity, line_total_paise
     FROM order_items WHERE order_id = $1 ORDER BY id`,
    [order.id]
  );
  const shipments = await executor.many(
    `SELECT status, courier_name, awb, tracking_url, updated_at FROM shipments
     WHERE order_id = $1 AND status NOT IN ('cancelled', 'failed') ORDER BY id`,
    [order.id]
  );
  return {
    orderNumber: order.order_number,
    channel: order.channel,
    status: order.status,
    paymentMethod: order.payment_method,
    paymentStatus: order.payment_status,
    currency: "INR",
    subtotal: order.subtotal_paise,
    shipping: order.shipping_paise,
    codFee: order.cod_fee_paise,
    tax: order.tax_paise,
    total: order.total_paise,
    // Kept for older account pages: amount in paise.
    amount: order.total_paise,
    items: items.map(function (item) {
      return {
        sku: item.sku,
        name: item.product_name,
        size: item.variant_label,
        qty: item.quantity,
        unitPrice: item.unit_price_paise,
        lineTotal: item.line_total_paise,
      };
    }),
    shippingAddress: order.shipping_address,
    shipments: shipments.map(function (s) {
      return { status: s.status, courier: s.courier_name, awb: s.awb, trackingUrl: s.tracking_url, updatedAt: s.updated_at };
    }),
    paymentDueBy: order.status === "pending_payment" ? order.reservation_expires_at : null,
    companyName: order.company_name,
    cancelReason: order.cancel_reason,
    createdAt: order.created_at,
    confirmedAt: order.confirmed_at,
  };
}

// Token in order links letting a guest view their own order without an
// account: an HMAC of the order number, so it can be recreated for any email.
function orderAccessToken(appSecret, orderNumber) {
  return crypto.createHmac("sha256", appSecret).update("order:" + orderNumber).digest("base64url").slice(0, 32);
}

function validOrderAccessToken(appSecret, orderNumber, token) {
  if (typeof token !== "string" || token.length !== 32) return false;
  const expected = Buffer.from(orderAccessToken(appSecret, orderNumber));
  const received = Buffer.from(token);
  return expected.length === received.length && crypto.timingSafeEqual(expected, received);
}

function orderLink(config, orderNumber) {
  return config.publicBaseUrl + "/order.html?number=" + encodeURIComponent(orderNumber) + "&token=" + orderAccessToken(config.appSecret, orderNumber);
}

module.exports = {
  addEvent,
  quoteCheckout,
  createRetailOrder,
  recordRazorpayCapture,
  recordRazorpayFailure,
  cancelOrder,
  expireUnpaidOrders,
  customerOrderView,
  orderLines,
  nextNumber,
  orderAccessToken,
  validOrderAccessToken,
  orderLink,
};
