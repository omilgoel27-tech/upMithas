"use strict";
// Wholesale: enquiry -> admin review -> quotation -> customer acceptance ->
// payment (bank transfer verified by an admin, or Razorpay MOCK) -> confirmed.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer, client, signUp, validAddress, stockOf, lastEmail } = require("./helpers");
const { expireUnpaidOrders } = require("../src/services/orders");
const { expireQuotes } = require("../src/services/quotations");

let server;
let admin;
let buyer;
before(async function () {
  server = await startServer({}, { razorpay: "fake", stock: 1000 });
  admin = await signUp(server.baseUrl, server.db, { role: "admin", prefix: "wadmin" });
  admin.client.cookie = "";
  await admin.client.post("/api/auth/login", { email: admin.email, password: "longpassword1" });
  buyer = await signUp(server.baseUrl, server.db, { verified: true, prefix: "buyer" });
  await server.services.settings.update("bankTransfer", { accountName: "Test Account", accountNumber: "000111222", ifsc: "TEST0000001" });
});
after(async function () { if (server) await server.stop(); });

async function sentQuote(items, extra) {
  const draft = await admin.client.post("/api/admin/quotations", Object.assign({
    customerEmail: buyer.email, customerName: "Buyer", companyName: "Sweet Shop Pvt Ltd", gstin: "09AAACA1234A1Z5",
    shippingPaise: 150000, items: items || [{ sku: "GUD-1KG", quantity: 200, unitPricePaise: 12000 }],
  }, extra || {}));
  assert.equal(draft.status, 201, draft.text);
  const sent = await admin.client.post("/api/admin/quotations/" + draft.json.quotation.id + "/send", { validDays: 10 });
  assert.equal(sent.status, 200, sent.text);
  return sent.json.quotation;
}

describe("wholesale quotation workflow", function () {
  it("turns an enquiry into a quotation the customer can see", async function () {
    const enquiry = await buyer.client.post("/api/wholesale", { name: "Buyer", company: "Sweet Shop", email: buyer.email, requirement: "101-500", gstin: "09AAACA1234A1Z5" });
    assert.equal(enquiry.status, 201);
    const enquiries = (await admin.client.get("/api/admin/enquiries?status=new")).json.enquiries;
    assert.ok(enquiries.some(function (e) { return e.id === enquiry.json.leadId && e.user_id === buyer.user.id; }));

    const quote = await sentQuote(null, { enquiryId: enquiry.json.leadId });
    assert.equal(quote.total_paise, 200 * 12000 + 150000);
    assert.equal((await server.db.one("SELECT status FROM wholesale_enquiries WHERE id = $1", [enquiry.json.leadId])).status, "quoted");
    const email = await lastEmail(server.db, buyer.email, "quotation_sent");
    assert.match(email.text_body, /₹25,500/);

    const quotes = (await buyer.client.get("/api/account/quotes")).json.quotes;
    assert.ok(quotes.some(function (q) { return q.quoteNumber === quote.quote_number && q.total === 2550000; }));
    const stranger = await signUp(server.baseUrl, server.db, { verified: true, prefix: "stranger" });
    assert.deepEqual((await stranger.client.get("/api/account/quotes")).json.quotes, [], "other customers cannot see it");
  });

  it("only lets the verified owner of the quoted email accept", async function () {
    const quote = await sentQuote();
    const body = { paymentMethod: "bank_transfer", deliveryAddress: validAddress };
    const unverified = await signUp(server.baseUrl, server.db, { prefix: "unverified" });
    assert.equal((await unverified.client.post("/api/account/quotes/" + quote.quote_number + "/accept", body)).status, 403);
    const stranger = await signUp(server.baseUrl, server.db, { verified: true, prefix: "other" });
    assert.equal((await stranger.client.post("/api/account/quotes/" + quote.quote_number + "/accept", body)).status, 404);
    assert.equal((await client(server.baseUrl).post("/api/account/quotes/" + quote.quote_number + "/accept", body)).status, 401);
  });

  it("accepts by bank transfer, reserves stock and confirms only after admin verification", async function () {
    const before = await stockOf(server.db, "GUD-1KG");
    const quote = await sentQuote();
    const accepted = await buyer.client.post("/api/account/quotes/" + quote.quote_number + "/accept", { paymentMethod: "bank_transfer", deliveryAddress: validAddress });
    assert.equal(accepted.status, 201, accepted.text);
    const orderNumber = accepted.json.orderNumber;
    assert.deepEqual(await stockOf(server.db, "GUD-1KG"), { on_hand: before.on_hand, reserved: before.reserved + 200 });
    const instructions = await lastEmail(server.db, buyer.email, "bank_transfer_instructions");
    assert.match(instructions.text_body, /Account number: 000111222/);
    assert.equal((await buyer.client.post("/api/account/quotes/" + quote.quote_number + "/accept", { paymentMethod: "bank_transfer", deliveryAddress: validAddress })).status, 409, "only once");

    assert.equal((await buyer.client.post("/api/orders/" + orderNumber + "/bank-transfer", { reference: "x" })).status, 400);
    const reported = await buyer.client.post("/api/orders/" + orderNumber + "/bank-transfer", { reference: "UTR123456789" });
    assert.equal(reported.status, 200, reported.text);
    let order = await server.db.one("SELECT status, payment_status FROM orders WHERE order_number = $1", [orderNumber]);
    assert.deepEqual(order, { status: "pending_payment", payment_status: "pending" }, "a customer report alone confirms nothing");

    // A reported transfer is never auto-expired while it waits for an admin.
    await server.db.query("UPDATE orders SET reservation_expires_at = now() - interval '1 day' WHERE order_number = $1", [orderNumber]);
    await expireUnpaidOrders(server.services);
    assert.equal((await server.db.one("SELECT status FROM orders WHERE order_number = $1", [orderNumber])).status, "pending_payment");

    assert.equal((await admin.client.post("/api/admin/orders/" + orderNumber + "/bank-transfer/verify", { amountPaise: 100 })).status, 400, "amount must match");
    const verified = await admin.client.post("/api/admin/orders/" + orderNumber + "/bank-transfer/verify", { amountPaise: 2550000 });
    assert.equal(verified.status, 200, verified.text);
    order = await server.db.one("SELECT status, payment_status, channel, gstin FROM orders WHERE order_number = $1", [orderNumber]);
    assert.deepEqual(order, { status: "confirmed", payment_status: "paid", channel: "wholesale", gstin: "09AAACA1234A1Z5" });
    assert.deepEqual(await stockOf(server.db, "GUD-1KG"), { on_hand: before.on_hand - 200, reserved: before.reserved });
    const payment = await server.db.one("SELECT status, bank_reference, verified_by FROM payments WHERE order_id = (SELECT id FROM orders WHERE order_number = $1)", [orderNumber]);
    assert.deepEqual(payment, { status: "verified", bank_reference: "UTR123456789", verified_by: admin.user.id });
  });

  it("accepts by Razorpay and confirms on payment", async function () {
    const quote = await sentQuote([{ sku: "KHAND-1KG", quantity: 50, unitPricePaise: 13000 }]);
    const accepted = await buyer.client.post("/api/account/quotes/" + quote.quote_number + "/accept", { paymentMethod: "razorpay", deliveryAddress: validAddress });
    assert.equal(accepted.status, 201, accepted.text);
    assert.equal(accepted.json.amount, 50 * 13000 + 150000);
    const rzp = server.razorpay;
    const verify = await client(server.baseUrl).post("/api/orders/verify", { orderId: accepted.json.orderId, paymentId: "pay_w1", signature: rzp.signature(accepted.json.orderId, "pay_w1") });
    assert.equal(verify.status, 200);
    assert.equal((await server.db.one("SELECT status FROM orders WHERE order_number = $1", [accepted.json.orderNumber])).status, "confirmed");
  });

  it("refuses quantities beyond available stock and expired or declined quotations", async function () {
    const tooBig = await sentQuote([{ sku: "SHAKAR-1KG", quantity: 5000, unitPricePaise: 10000 }]);
    const response = await buyer.client.post("/api/account/quotes/" + tooBig.quote_number + "/accept", { paymentMethod: "bank_transfer", deliveryAddress: validAddress });
    assert.equal(response.status, 409);
    assert.equal(response.json.code, "OUT_OF_STOCK");
    assert.equal((await server.db.one("SELECT status FROM quotations WHERE quote_number = $1", [tooBig.quote_number])).status, "sent", "quote stays open");

    const expiring = await sentQuote();
    await server.db.query("UPDATE quotations SET valid_until = now() - interval '1 minute' WHERE quote_number = $1", [expiring.quote_number]);
    assert.equal((await buyer.client.post("/api/account/quotes/" + expiring.quote_number + "/accept", { paymentMethod: "bank_transfer", deliveryAddress: validAddress })).status, 409);
    await expireQuotes(server.services);
    assert.equal((await server.db.one("SELECT status FROM quotations WHERE quote_number = $1", [expiring.quote_number])).status, "expired");

    const declined = await sentQuote();
    assert.equal((await buyer.client.post("/api/account/quotes/" + declined.quote_number + "/reject")).status, 200);
    assert.equal((await buyer.client.post("/api/account/quotes/" + declined.quote_number + "/accept", { paymentMethod: "bank_transfer", deliveryAddress: validAddress })).status, 409);
  });

  it("does not allow bank transfer for retail checkout", async function () {
    const response = await client(server.baseUrl).post("/api/orders/create", {
      items: [{ sku: "GUD-1KG", qty: 1 }], deliveryAddress: validAddress, billingAddress: validAddress, paymentMethod: "bank_transfer",
    });
    assert.equal(response.status, 400);
  });
});
