"use strict";
// Admin API: role enforcement, catalogue and stock management, fulfilment,
// refunds (Razorpay MOCK and manual), settings and the audit log.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { startServer, client, signUp, validAddress, stockOf, lastEmail } = require("./helpers");
const { lowStockAlerts } = require("../src/jobs");

let server;
let admin;
let staff;
let customer;
before(async function () {
  server = await startServer({ RAZORPAY_WEBHOOK_SECRET: "whsec_admin_test" }, { razorpay: "fake" });
  admin = await signUp(server.baseUrl, server.db, { role: "admin", prefix: "admin" });
  staff = await signUp(server.baseUrl, server.db, { role: "staff", prefix: "staff" });
  customer = await signUp(server.baseUrl, server.db, { prefix: "cust" });
  // Roles were set directly in the database; sign in again to be safe.
  for (const account of [admin, staff]) {
    account.client.cookie = "";
    await account.client.post("/api/auth/login", { email: account.email, password: "longpassword1" });
  }
});
after(async function () { if (server) await server.stop(); });

async function paidOrder(qty) {
  const created = await client(server.baseUrl).post("/api/orders/create", {
    items: [{ sku: "GUD-1KG", qty: qty || 1 }], deliveryAddress: validAddress, billingAddress: validAddress,
  });
  assert.equal(created.status, 201, created.text);
  const rzp = server.razorpay;
  const paymentId = "pay_" + crypto.randomBytes(5).toString("hex");
  await client(server.baseUrl).post("/api/orders/verify", { orderId: created.json.orderId, paymentId: paymentId, signature: rzp.signature(created.json.orderId, paymentId) });
  return created.json.orderNumber;
}

describe("access control (enforced on the server)", function () {
  it("refuses anonymous users and customers", async function () {
    assert.equal((await client(server.baseUrl).get("/api/admin/dashboard")).status, 401);
    assert.equal((await customer.client.get("/api/admin/dashboard")).status, 403);
    assert.equal((await customer.client.get("/api/admin/orders")).status, 403);
  });

  it("lets staff run operations but not change money, prices, stock or settings", async function () {
    assert.equal((await staff.client.get("/api/admin/dashboard")).status, 200);
    assert.equal((await staff.client.get("/api/admin/orders")).status, 200);
    assert.equal((await staff.client.get("/api/admin/settings")).status, 403);
    assert.equal((await staff.client.put("/api/admin/settings/checkout", { codEnabled: true })).status, 403);
    assert.equal((await staff.client.post("/api/admin/categories", { slug: "x", name: "X" })).status, 403);
    assert.equal((await staff.client.post("/api/admin/inventory/1/adjust", { change: 5, note: "x" })).status, 403);
    assert.equal((await staff.client.post("/api/admin/orders/UPM000001/refunds", { amountPaise: 100 })).status, 403);
    assert.equal((await staff.client.put("/api/admin/customers/" + customer.user.id, { role: "admin" })).status, 403);
  });

  it("ends a user's sessions when an admin changes their role", async function () {
    const target = await signUp(server.baseUrl, server.db, { verified: true, prefix: "promote" });
    const response = await admin.client.put("/api/admin/customers/" + target.user.id, { role: "staff" });
    assert.equal(response.status, 200, response.text);
    assert.deepEqual((await target.client.get("/api/auth/me")).json, { user: null });
    assert.equal((await admin.client.put("/api/admin/customers/" + admin.user.id, { role: "customer" })).status, 409, "cannot demote yourself");
  });
});

describe("catalogue and stock management", function () {
  it("creates a category, product and variant that appear in the shop", async function () {
    const category = await admin.client.post("/api/admin/categories", { slug: "sweets", name: "Sweets" });
    assert.equal(category.status, 201, category.text);
    const product = await admin.client.post("/api/admin/products", {
      slug: "test-laddoo", name: "Test Laddoo", categoryId: category.json.category.id, hsnCode: "1704",
      images: [{ url: "images/gud.png", alt: "Laddoo" }],
    });
    assert.equal(product.status, 201, product.text);
    assert.equal((await admin.client.post("/api/admin/products", { slug: "bad", name: "B", images: [{ url: "javascript:alert(1)" }] })).status, 400);

    const variant = await admin.client.post("/api/admin/products/" + product.json.product.id + "/variants", {
      sku: "LADDOO-500G", label: "500g", weightGrams: 500, pricePaise: 25000, mrpPaise: 30000, lowStockThreshold: 2,
    });
    assert.equal(variant.status, 201, variant.text);
    assert.equal((await admin.client.post("/api/admin/products/" + product.json.product.id + "/variants", {
      sku: "LADDOO-1KG", label: "1kg", weightGrams: 1000, pricePaise: 25000, mrpPaise: 100,
    })).status, 400, "MRP below price");

    let shop = (await client(server.baseUrl).get("/api/products?category=sweets")).json.products;
    assert.equal(shop.length, 1);
    assert.equal(shop[0].variants[0].inStock, false, "new variants start with no stock");

    const adjust = await admin.client.post("/api/admin/inventory/" + variant.json.variant.id + "/adjust", { change: 10, note: "First batch" });
    assert.equal(adjust.status, 200, adjust.text);
    assert.equal((await admin.client.post("/api/admin/inventory/" + variant.json.variant.id + "/adjust", { change: 3 })).status, 400, "reason required");
    shop = (await client(server.baseUrl).get("/api/products?q=laddoo")).json.products;
    assert.equal(shop[0].variants[0].inStock, true);
    assert.equal(shop[0].variants[0].pricePaise, 25000);

    const movements = await admin.client.get("/api/admin/inventory/" + variant.json.variant.id + "/movements");
    assert.equal(movements.json.movements[0].note, "First batch");
    assert.equal(movements.json.movements[0].actor_email, admin.email);
  });

  it("changes a price for new orders only", async function () {
    const before = await paidOrder(1);
    const variant = await server.db.one("SELECT id FROM product_variants WHERE sku = 'GUD-1KG'");
    const update = await admin.client.put("/api/admin/variants/" + variant.id, { sku: "GUD-1KG", label: "1kg", weightGrams: 1000, pricePaise: 17500 });
    assert.equal(update.status, 200, update.text);
    const old = await server.db.one("SELECT total_paise FROM orders WHERE order_number = $1", [before]);
    assert.equal(old.total_paise, 16000);
    const quote = await client(server.baseUrl).post("/api/orders/quote", { items: [{ sku: "GUD-1KG", qty: 1 }] });
    assert.equal(quote.json.subtotal, 17500);
    const log = await admin.client.get("/api/admin/audit-log");
    assert.ok(log.json.entries.some(function (e) { return e.action === "variant_updated" && e.data.previousPricePaise === 16000; }));
    await admin.client.put("/api/admin/variants/" + variant.id, { sku: "GUD-1KG", label: "1kg", weightGrams: 1000, pricePaise: 16000 });
  });

  it("alerts the admin once when stock runs low", async function () {
    await admin.client.put("/api/admin/settings/notifications", { adminEmail: "owner@example.com" });
    await server.db.query("UPDATE inventory SET on_hand = 2, reserved = 0, low_stock_threshold = 5, low_stock_alerted_at = NULL FROM product_variants v WHERE v.id = inventory.variant_id AND v.sku = 'KHAND-1KG'");
    const first = await lowStockAlerts(server.services);
    assert.ok(first.alerted >= 1);
    const email = await lastEmail(server.db, "owner@example.com", "low_stock");
    assert.match(email.text_body, /Desi Khand \(1kg, KHAND-1KG\): 2 available/);
    const second = await lowStockAlerts(server.services);
    assert.equal(second.alerted, 0, "not repeated");
    await server.db.query("UPDATE inventory SET on_hand = 100, low_stock_threshold = 10 FROM product_variants v WHERE v.id = inventory.variant_id AND v.sku = 'KHAND-1KG'");
  });
});

describe("fulfilment and refunds", function () {
  it("moves an order through packing, shipping and delivery with an audit trail", async function () {
    const orderNumber = await paidOrder(1);
    const ship = await staff.client.post("/api/admin/orders/" + orderNumber + "/status", { status: "shipped" });
    assert.equal(ship.status, 409, "cannot skip packing");
    assert.equal((await staff.client.post("/api/admin/orders/" + orderNumber + "/status", { status: "processing" })).status, 200);
    assert.equal((await staff.client.post("/api/admin/orders/" + orderNumber + "/status", { status: "shipped" })).status, 200);
    assert.equal((await staff.client.post("/api/admin/orders/" + orderNumber + "/status", { status: "delivered" })).status, 200);
    const detail = await staff.client.get("/api/admin/orders/" + orderNumber);
    assert.equal(detail.json.order.status, "delivered");
    assert.deepEqual(detail.json.events.map(function (e) { return e.event; }), ["order_placed", "payment_captured", "status_changed", "status_changed", "status_changed"]);
    assert.equal(detail.json.events[2].actor_email, staff.email);
    assert.ok(await lastEmail(server.db, validAddress.email, "order_shipped"));
  });

  it("marks cash on delivery as collected on delivery", async function () {
    await admin.client.put("/api/admin/settings/checkout", { codEnabled: true });
    const created = await client(server.baseUrl).post("/api/orders/create", {
      items: [{ sku: "SHAKAR-1KG", qty: 1 }], deliveryAddress: validAddress, billingAddress: validAddress, paymentMethod: "cod",
    });
    const n = created.json.orderNumber;
    for (const status of ["processing", "shipped", "delivered"]) {
      assert.equal((await staff.client.post("/api/admin/orders/" + n + "/status", { status: status })).status, 200);
    }
    const order = await server.db.one("SELECT payment_status, amount_paid_paise FROM orders WHERE order_number = $1", [n]);
    assert.deepEqual(order, { payment_status: "paid", amount_paid_paise: 16000 });
    await admin.client.put("/api/admin/settings/checkout", { codEnabled: false });
  });

  it("cancels a paid order, restocks it and refunds through Razorpay (partial then full)", async function () {
    const stockBefore = await stockOf(server.db, "GUD-1KG");
    const orderNumber = await paidOrder(2);
    const cancel = await staff.client.post("/api/admin/orders/" + orderNumber + "/cancel", { reason: "Customer request" });
    assert.equal(cancel.status, 200, cancel.text);
    assert.deepEqual(await stockOf(server.db, "GUD-1KG"), stockBefore, "stock returned");
    let order = await server.db.one("SELECT payment_status, needs_attention FROM orders WHERE order_number = $1", [orderNumber]);
    assert.deepEqual(order, { payment_status: "refund_pending", needs_attention: true });

    assert.equal((await admin.client.post("/api/admin/orders/" + orderNumber + "/refunds", { amountPaise: 40000 })).status, 409, "more than paid");
    const partial = await admin.client.post("/api/admin/orders/" + orderNumber + "/refunds", { amountPaise: 10000, reason: "Partial" });
    assert.equal(partial.status, 201, partial.text);
    assert.equal(partial.json.refund.status, "processed");
    order = await server.db.one("SELECT payment_status, amount_refunded_paise FROM orders WHERE order_number = $1", [orderNumber]);
    assert.deepEqual(order, { payment_status: "partially_refunded", amount_refunded_paise: 10000 });

    await admin.client.post("/api/admin/orders/" + orderNumber + "/refunds", { amountPaise: 22000 });
    order = await server.db.one("SELECT payment_status, amount_refunded_paise, needs_attention FROM orders WHERE order_number = $1", [orderNumber]);
    assert.deepEqual(order, { payment_status: "refunded", amount_refunded_paise: 32000, needs_attention: false });
    assert.equal(server.razorpay.refunds.length >= 2, true);
    assert.ok(await lastEmail(server.db, validAddress.email, "refund_processed"));
  });

  it("records a failed Razorpay refund without changing the order", async function () {
    const orderNumber = await paidOrder(1);
    server.razorpay.failNextRefund = true;
    const response = await admin.client.post("/api/admin/orders/" + orderNumber + "/refunds", { amountPaise: 16000 });
    assert.equal(response.status, 502);
    assert.match(response.json.error, /Simulated refund failure/);
    const refund = await server.db.one("SELECT r.status FROM refunds r JOIN orders o ON o.id = r.order_id WHERE o.order_number = $1", [orderNumber]);
    assert.equal(refund.status, "failed");
    assert.equal((await server.db.one("SELECT amount_refunded_paise FROM orders WHERE order_number = $1", [orderNumber])).amount_refunded_paise, 0);
  });

  it("completes a pending refund from the refund.processed webhook once", async function () {
    const orderNumber = await paidOrder(1);
    const order = await server.db.one("SELECT id FROM orders WHERE order_number = $1", [orderNumber]);
    const payment = await server.db.one("SELECT id FROM payments WHERE order_id = $1", [order.id]);
    await server.db.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [order.id]);
    await server.db.query("INSERT INTO refunds (order_id, payment_id, amount_paise, method, status, razorpay_refund_id) VALUES ($1, $2, 16000, 'razorpay', 'pending', 'rfnd_webhook1')", [order.id, payment.id]);
    const body = JSON.stringify({ event: "refund.processed", payload: { refund: { entity: { id: "rfnd_webhook1", amount: 16000, status: "processed" } } } });
    const send = function (eventId) {
      return client(server.baseUrl).post("/api/webhooks/razorpay", body, {
        "x-razorpay-signature": crypto.createHmac("sha256", "whsec_admin_test").update(body).digest("hex"), "x-razorpay-event-id": eventId,
      });
    };
    assert.equal((await send("evt_rf1")).json.outcome, "processed");
    assert.equal((await send("evt_rf2")).json.outcome, "already_processed");
    const row = await server.db.one("SELECT payment_status, amount_refunded_paise FROM orders WHERE id = $1", [order.id]);
    assert.deepEqual(row, { payment_status: "refunded", amount_refunded_paise: 16000 });
  });
});

describe("business settings", function () {
  it("validates and saves settings and reports missing business details", async function () {
    let response = await admin.client.get("/api/admin/settings");
    assert.ok(response.json.missingBusinessDetails.includes("business.gstin"));
    assert.equal((await admin.client.put("/api/admin/settings/checkout", { codFeePaise: -5 })).status, 400);
    assert.equal((await admin.client.put("/api/admin/settings/checkout", { unknownThing: 1 })).status, 400);
    assert.equal((await admin.client.put("/api/admin/settings/business", { gstin: 123 })).status, 400);
    response = await admin.client.put("/api/admin/settings/business", { supportEmail: "help@example.com" });
    assert.equal(response.status, 200);
    assert.equal(response.json.settings.supportEmail, "help@example.com");
    const dashboard = await staff.client.get("/api/admin/dashboard");
    assert.equal(dashboard.json.integrations.razorpay, "test");
    assert.equal(dashboard.json.integrations.shipping, "mock");
  });
});
