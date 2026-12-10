"use strict";
// Orders, payments and stock. Razorpay is a local MOCK (see helpers.js);
// webhook requests are signed here exactly as Razorpay signs them.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { startServer, client, validAddress, lastEmail, stockOf } = require("./helpers");
const { expireUnpaidOrders } = require("../src/services/orders");

const webhookSecret = "whsec_test_not_real";
let server;
let rzp;

before(async function () {
  server = await startServer({ RAZORPAY_WEBHOOK_SECRET: webhookSecret }, { razorpay: "fake" });
  rzp = server.razorpay;
});
after(async function () { if (server) await server.stop(); });

const cart = [{ sku: "KHAND-1KG", qty: 2 }];

async function setStock(sku, onHand) {
  await server.db.query(
    "UPDATE inventory SET on_hand = $2, reserved = 0 FROM product_variants v WHERE v.id = inventory.variant_id AND v.sku = $1",
    [sku, onHand]
  );
}

async function setCheckout(values) {
  await server.services.settings.update("checkout", values);
}

async function placeOnlineOrder(c, items, email) {
  const address = Object.assign({}, validAddress, email ? { email: email } : {});
  const response = await (c || client(server.baseUrl)).post("/api/orders/create", {
    items: items || cart, deliveryAddress: address, billingAddress: address, paymentMethod: "razorpay",
  });
  assert.equal(response.status, 201, response.text);
  return response.json;
}

function webhook(event, payment, eventId) {
  const body = JSON.stringify({ event: event, payload: { payment: { entity: payment } } });
  const signature = crypto.createHmac("sha256", webhookSecret).update(body).digest("hex");
  return client(server.baseUrl).post("/api/webhooks/razorpay", body, {
    "x-razorpay-signature": signature,
    "x-razorpay-event-id": eventId || "evt_" + crypto.randomBytes(6).toString("hex"),
  });
}

async function orderRow(orderNumber) {
  return server.db.one("SELECT * FROM orders WHERE order_number = $1", [orderNumber]);
}

describe("online payment (Razorpay mock)", function () {
  it("creates an order from database prices and reserves stock", async function () {
    await setStock("KHAND-1KG", 100);
    const tampered = [{ sku: "KHAND-1KG", qty: 2, price: 1, unitPrice: 1 }];
    const created = await placeOnlineOrder(null, tampered);
    assert.match(created.orderNumber, /^UPM\d{6}$/);
    assert.equal(created.amount, 32000, "client-sent prices are ignored");
    assert.equal(created.keyId, "rzp_test_fake");
    const providerOrder = rzp.createdOrders.find(function (o) { return o.id === created.orderId; });
    assert.equal(providerOrder.amount, 32000);
    assert.equal(providerOrder.receipt, created.orderNumber);
    assert.deepEqual(await stockOf(server.db, "KHAND-1KG"), { on_hand: 100, reserved: 2 });
    const order = await orderRow(created.orderNumber);
    assert.equal(order.status, "pending_payment");
    assert.equal(order.payment_status, "pending");
  });

  it("confirms the order once on a correctly signed payment and is idempotent", async function () {
    await setStock("KHAND-1KG", 100);
    const created = await placeOnlineOrder(null, null, "buyer1@example.com");
    const c = client(server.baseUrl);
    const bad = await c.post("/api/orders/verify", { orderId: created.orderId, paymentId: "pay_1", signature: rzp.signature(created.orderId, "pay_other") });
    assert.equal(bad.status, 400);
    assert.equal((await orderRow(created.orderNumber)).status, "pending_payment");

    const body = { orderId: created.orderId, paymentId: "pay_ok1", signature: rzp.signature(created.orderId, "pay_ok1") };
    const ok = await c.post("/api/orders/verify", body);
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.orderNumber, created.orderNumber);
    const order = await orderRow(created.orderNumber);
    assert.equal(order.status, "confirmed");
    assert.equal(order.payment_status, "paid");
    assert.equal(order.amount_paid_paise, 32000);
    assert.deepEqual(await stockOf(server.db, "KHAND-1KG"), { on_hand: 98, reserved: 0 });
    assert.ok(await lastEmail(server.db, "buyer1@example.com", "order_confirmed"), "confirmation email queued");

    assert.equal((await c.post("/api/orders/verify", body)).status, 200, "repeat is accepted");
    assert.deepEqual(await stockOf(server.db, "KHAND-1KG"), { on_hand: 98, reserved: 0 }, "stock committed only once");

    const second = await c.post("/api/orders/verify", { orderId: created.orderId, paymentId: "pay_ok2", signature: rzp.signature(created.orderId, "pay_ok2") });
    assert.equal(second.status, 409);
    assert.equal((await orderRow(created.orderNumber)).needs_attention, true, "duplicate payment flagged for refund");
  });

  it("rejects verification for unknown Razorpay orders", async function () {
    const response = await client(server.baseUrl).post("/api/orders/verify", { orderId: "order_unknown", paymentId: "pay_x", signature: rzp.signature("order_unknown", "pay_x") });
    assert.equal(response.status, 404);
  });

  it("refuses to sell more than is in stock", async function () {
    await setStock("GUD-1KG", 3);
    const response = await client(server.baseUrl).post("/api/orders/create", {
      items: [{ sku: "GUD-1KG", qty: 4 }], deliveryAddress: validAddress, billingAddress: validAddress,
    });
    assert.equal(response.status, 409);
    assert.equal(response.json.code, "OUT_OF_STOCK");
    assert.match(response.json.error, /only 3 left/);
    assert.deepEqual(await stockOf(server.db, "GUD-1KG"), { on_hand: 3, reserved: 0 });
    assert.equal((await server.db.one("SELECT count(*)::int AS n FROM orders WHERE total_paise = 64000")).n, 0, "no order row left behind");
  });

  it("never oversells under concurrent checkouts", async function () {
    await setStock("SHAKAR-1KG", 5);
    const attempts = await Promise.all(Array.from({ length: 12 }, function () {
      return client(server.baseUrl).post("/api/orders/create", {
        items: [{ sku: "SHAKAR-1KG", qty: 1 }], deliveryAddress: validAddress, billingAddress: validAddress,
      });
    }));
    const statuses = attempts.map(function (r) { return r.status; });
    assert.equal(statuses.filter(function (s) { return s === 201; }).length, 5, statuses.join(","));
    assert.equal(statuses.filter(function (s) { return s === 409; }).length, 7);
    assert.deepEqual(await stockOf(server.db, "SHAKAR-1KG"), { on_hand: 5, reserved: 5 });
  });

  it("releases the stock when Razorpay cannot create the payment", async function () {
    await setStock("KHAND-1KG", 10);
    rzp.failNextOrderCreate = true;
    const response = await client(server.baseUrl).post("/api/orders/create", { items: cart, deliveryAddress: validAddress, billingAddress: validAddress });
    assert.equal(response.status, 502);
    assert.equal(response.json.error, "Could not start payment. Please try again.");
    assert.deepEqual(await stockOf(server.db, "KHAND-1KG"), { on_hand: 10, reserved: 0 });
    const order = await server.db.one("SELECT status, stock_state FROM orders ORDER BY id DESC LIMIT 1");
    assert.deepEqual(order, { status: "cancelled", stock_state: "released" });
  });
});

describe("Razorpay webhooks", function () {
  it("rejects unsigned or wrongly signed webhooks", async function () {
    const unsigned = await client(server.baseUrl).post("/api/webhooks/razorpay", JSON.stringify({ event: "payment.captured" }));
    assert.equal(unsigned.status, 400);
    const body = JSON.stringify({ event: "payment.captured", payload: {} });
    const wrong = await client(server.baseUrl).post("/api/webhooks/razorpay", body, {
      "x-razorpay-signature": crypto.createHmac("sha256", "other").update(body).digest("hex"),
    });
    assert.equal(wrong.status, 400);
  });

  it("confirms an order from payment.captured once, even when delivered twice", async function () {
    await setStock("KHAND-1KG", 50);
    const created = await placeOnlineOrder();
    const payment = { id: "pay_wh1", order_id: created.orderId, method: "upi", amount: 32000, status: "captured" };
    const first = await webhook("payment.captured", payment, "evt_dup_1");
    assert.equal(first.status, 200, first.text);
    assert.equal(first.json.outcome, "paid");
    const again = await webhook("payment.captured", payment, "evt_dup_1");
    assert.deepEqual(again.json, { status: "duplicate" });
    const sameEventNewId = await webhook("order.paid", payment, "evt_dup_2");
    assert.equal(sameEventNewId.json.outcome, "already_paid");
    assert.deepEqual(await stockOf(server.db, "KHAND-1KG"), { on_hand: 48, reserved: 0 });
    const row = await orderRow(created.orderNumber);
    assert.equal(row.status, "confirmed");
    assert.equal((await server.db.one("SELECT method FROM payments WHERE razorpay_order_id = $1", [created.orderId])).method, "upi");
  });

  it("records failed payment attempts without cancelling the order", async function () {
    const created = await placeOnlineOrder();
    const response = await webhook("payment.failed", { id: "pay_fail", order_id: created.orderId, error_code: "BAD_REQUEST_ERROR", error_description: "Card declined" });
    assert.equal(response.json.outcome, "recorded");
    assert.equal((await orderRow(created.orderNumber)).status, "pending_payment");
    const payment = await server.db.one("SELECT status, error_description FROM payments WHERE razorpay_order_id = $1", [created.orderId]);
    assert.deepEqual(payment, { status: "failed", error_description: "Card declined" });
  });

  it("acknowledges events it does not handle", async function () {
    const response = await webhook("payment.authorized", { id: "pay_a", order_id: "order_none" });
    assert.equal(response.status, 200);
    assert.equal(response.json.outcome, "ignored");
  });
});

describe("unpaid orders", function () {
  async function expireNow(orderNumber) {
    await server.db.query("UPDATE orders SET reservation_expires_at = now() - interval '1 minute' WHERE order_number = $1", [orderNumber]);
  }

  it("cancels orders when the payment window ends and releases their stock", async function () {
    await setStock("GUD-1KG", 10);
    const created = await placeOnlineOrder(null, [{ sku: "GUD-1KG", qty: 3 }]);
    await expireNow(created.orderNumber);
    const summary = await expireUnpaidOrders(server.services);
    assert.ok(summary.cancelled >= 1);
    const row = await orderRow(created.orderNumber);
    assert.equal(row.status, "cancelled");
    assert.equal(row.payment_status, "voided");
    assert.deepEqual(await stockOf(server.db, "GUD-1KG"), { on_hand: 10, reserved: 0 });
  });

  it("asks Razorpay before expiring and confirms orders whose payment was captured (missed webhook)", async function () {
    await setStock("GUD-1KG", 10);
    const created = await placeOnlineOrder(null, [{ sku: "GUD-1KG", qty: 1 }]);
    rzp.paymentsByOrder[created.orderId] = [{ id: "pay_missed", status: "captured", method: "card" }];
    await expireNow(created.orderNumber);
    const summary = await expireUnpaidOrders(server.services);
    assert.equal(summary.reconciled, 1);
    assert.equal((await orderRow(created.orderNumber)).status, "confirmed");
    assert.deepEqual(await stockOf(server.db, "GUD-1KG"), { on_hand: 9, reserved: 0 });
  });

  it("confirms a late payment when stock is still available", async function () {
    await setStock("GUD-1KG", 10);
    const created = await placeOnlineOrder(null, [{ sku: "GUD-1KG", qty: 2 }]);
    await expireNow(created.orderNumber);
    await expireUnpaidOrders(server.services);
    const response = await webhook("payment.captured", { id: "pay_late_ok", order_id: created.orderId, method: "upi" });
    assert.equal(response.json.outcome, "late_confirmed");
    const row = await orderRow(created.orderNumber);
    assert.equal(row.status, "confirmed");
    assert.equal(row.payment_status, "paid");
    assert.deepEqual(await stockOf(server.db, "GUD-1KG"), { on_hand: 8, reserved: 0 });
  });

  it("flags a late payment for refund when the stock has gone", async function () {
    await setStock("GUD-1KG", 2);
    const created = await placeOnlineOrder(null, [{ sku: "GUD-1KG", qty: 2 }]);
    await expireNow(created.orderNumber);
    await expireUnpaidOrders(server.services);
    await setStock("GUD-1KG", 1);
    const response = await webhook("payment.captured", { id: "pay_late_no_stock", order_id: created.orderId, method: "upi" });
    assert.equal(response.json.outcome, "needs_review");
    const row = await orderRow(created.orderNumber);
    assert.equal(row.status, "cancelled");
    assert.equal(row.payment_status, "refund_pending");
    assert.equal(row.needs_attention, true);
    assert.deepEqual(await stockOf(server.db, "GUD-1KG"), { on_hand: 1, reserved: 0 }, "stock untouched");
  });

  it("lets the customer view and cancel an unpaid order with the link token", async function () {
    await setStock("KHAND-1KG", 10);
    const created = await placeOnlineOrder();
    const guest = client(server.baseUrl);
    assert.equal((await guest.get("/api/orders/" + created.orderNumber)).status, 404, "no token, no access");
    assert.equal((await guest.get("/api/orders/" + created.orderNumber + "?token=" + "x".repeat(32))).status, 404);
    const view = await guest.get("/api/orders/" + created.orderNumber + "?token=" + created.accessToken);
    assert.equal(view.status, 200);
    assert.equal(view.json.order.status, "pending_payment");
    assert.equal(view.json.order.razorpay.orderId, created.orderId, "can retry payment");

    const cancel = await guest.post("/api/orders/" + created.orderNumber + "/cancel", { token: created.accessToken });
    assert.equal(cancel.status, 200, cancel.text);
    assert.equal(cancel.json.order.status, "cancelled");
    assert.deepEqual(await stockOf(server.db, "KHAND-1KG"), { on_hand: 10, reserved: 0 });
  });
});

describe("cash on delivery", function () {
  const codOrder = { items: [{ sku: "KHAND-1KG", qty: 1 }], deliveryAddress: validAddress, billingAddress: validAddress, paymentMethod: "cod" };

  it("is refused while COD is switched off", async function () {
    await setCheckout({ codEnabled: false });
    const response = await client(server.baseUrl).post("/api/orders/create", codOrder);
    assert.equal(response.status, 422);
    assert.match(response.json.error, /not available/);
  });

  it("confirms the order immediately, commits stock and adds the COD fee", async function () {
    await setStock("KHAND-1KG", 10);
    await setCheckout({ codEnabled: true, codFeePaise: 4000, codMaxOrderPaise: 0, shippingFeePaise: 5000, freeShippingThresholdPaise: 50000 });
    const quote = await client(server.baseUrl).post("/api/orders/quote", { items: codOrder.items });
    assert.equal(quote.json.subtotal, 16000);
    assert.equal(quote.json.shipping, 5000);
    assert.deepEqual(quote.json.cod, { available: true, fee: 4000, reason: "" });

    const response = await client(server.baseUrl).post("/api/orders/create", codOrder);
    assert.equal(response.status, 201, response.text);
    assert.equal(response.json.status, "confirmed");
    assert.equal(response.json.amount, 16000 + 5000 + 4000);
    const row = await orderRow(response.json.orderNumber);
    assert.equal(row.payment_status, "cod_pending");
    assert.equal(row.stock_state, "committed");
    assert.deepEqual(await stockOf(server.db, "KHAND-1KG"), { on_hand: 9, reserved: 0 });
    assert.equal(rzp.createdOrders.filter(function (o) { return o.receipt === response.json.orderNumber; }).length, 0, "no Razorpay order");

    const cancel = await client(server.baseUrl).post("/api/orders/" + response.json.orderNumber + "/cancel", { token: response.json.accessToken });
    assert.equal(cancel.status, 409, "customers cannot cancel confirmed orders themselves");
  });

  it("applies free shipping and the COD order limit", async function () {
    await setCheckout({ codEnabled: true, codFeePaise: 0, codMaxOrderPaise: 40000, shippingFeePaise: 5000, freeShippingThresholdPaise: 40000 });
    const big = await client(server.baseUrl).post("/api/orders/quote", { items: [{ sku: "KHAND-1KG", qty: 3 }] });
    assert.equal(big.json.shipping, 0, "free shipping at or above the threshold");
    assert.equal(big.json.cod.available, false);
    assert.match(big.json.cod.reason, /up to ₹400/);
    const response = await client(server.baseUrl).post("/api/orders/create", Object.assign({}, codOrder, { items: [{ sku: "KHAND-1KG", qty: 3 }] }));
    assert.equal(response.status, 422);
    await setCheckout({ codEnabled: false, codMaxOrderPaise: 0, shippingFeePaise: 0, freeShippingThresholdPaise: 0 });
  });
});
