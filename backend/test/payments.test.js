"use strict";
// Razorpay payment verification with fake test credentials. No request is ever
// sent to Razorpay: verification is a local HMAC check against stored orders.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer, client, dbRun, dbGet, razorpaySignature, validAddress } = require("./helpers");

const secret = "test_secret_not_real";
let server;

before(async function () {
  server = await startServer({ RAZORPAY_KEY_ID: "rzp_test_fake", RAZORPAY_KEY_SECRET: secret });
});
after(async function () { if (server) await server.stop(); });

async function createdOrder(orderId) {
  const address = JSON.stringify(validAddress);
  await dbRun(server.databasePath,
    `INSERT INTO checkout_orders (razorpay_order_id, user_id, amount_paise, currency, status, items, delivery_address, billing_address)
     VALUES (?, NULL, 16000, 'INR', 'created', '[]', ?, ?)`,
    [orderId, address, address]);
}

describe("payment verification", function () {
  it("rejects missing details and bad signatures", async function () {
    const c = client(server.baseUrl);
    await createdOrder("order_badsig");
    assert.equal((await c.post("/api/orders/verify", { orderId: "order_badsig" })).status, 400);
    assert.equal((await c.post("/api/orders/verify", { orderId: "order_badsig", paymentId: "pay_1", signature: "zz" })).status, 400);
    const wrong = razorpaySignature("other_secret", "order_badsig", "pay_1");
    const response = await c.post("/api/orders/verify", { orderId: "order_badsig", paymentId: "pay_1", signature: wrong });
    assert.equal(response.status, 400);
    assert.equal((await dbGet(server.databasePath, "SELECT status FROM checkout_orders WHERE razorpay_order_id = ?", ["order_badsig"])).status, "created");
  });

  it("returns 404 for a correctly signed but unknown order", async function () {
    const response = await client(server.baseUrl).post("/api/orders/verify", {
      orderId: "order_unknown", paymentId: "pay_2", signature: razorpaySignature(secret, "order_unknown", "pay_2"),
    });
    assert.equal(response.status, 404);
  });

  it("marks an order paid once and is idempotent for the same payment", async function () {
    const c = client(server.baseUrl);
    await createdOrder("order_good");
    const body = { orderId: "order_good", paymentId: "pay_good", signature: razorpaySignature(secret, "order_good", "pay_good") };
    assert.deepEqual((await c.post("/api/orders/verify", body)).json, { success: true });
    const row = await dbGet(server.databasePath, "SELECT status, payment_id, paid_at FROM checkout_orders WHERE razorpay_order_id = ?", ["order_good"]);
    assert.equal(row.status, "paid");
    assert.equal(row.payment_id, "pay_good");
    assert.ok(row.paid_at);

    assert.deepEqual((await c.post("/api/orders/verify", body)).json, { success: true }, "repeat is accepted");

    const other = { orderId: "order_good", paymentId: "pay_other", signature: razorpaySignature(secret, "order_good", "pay_other") };
    assert.equal((await c.post("/api/orders/verify", other)).status, 409);
  });
});
