"use strict";
// Shipping: the MOCK provider end to end, and the Shiprocket adapter against a
// local STUB server shaped like Shiprocket's documented API. The stub proves
// our request flow and parsing logic only; real field names still need
// checking with Shiprocket test credentials (see docs/WORKLOG.md).
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { startServer, client, signUp, validAddress, lastEmail } = require("./helpers");
const { createShiprocketProvider } = require("../src/services/shipping/shiprocket");
const { mapCourierStatus, isAdvance } = require("../src/services/shipping/status");

describe("shipping with the mock provider", function () {
  let server;
  let staff;
  before(async function () {
    server = await startServer({ SHIPPING_MOCK_UNSERVICEABLE: "744301", SHIPPING_MOCK_NO_COD: "110001" }, { razorpay: "fake" });
    await server.services.settings.update("checkout", { codEnabled: true });
    staff = await signUp(server.baseUrl, server.db, { role: "staff", prefix: "ship" });
    staff.client.cookie = "";
    await staff.client.post("/api/auth/login", { email: staff.email, password: "longpassword1" });
  });
  after(async function () { if (server) await server.stop(); });

  async function codOrder() {
    const response = await client(server.baseUrl).post("/api/orders/create", {
      items: [{ sku: "GUD-1KG", qty: 1 }], deliveryAddress: validAddress, billingAddress: validAddress, paymentMethod: "cod",
    });
    assert.equal(response.status, 201, response.text);
    return response.json.orderNumber;
  }

  it("checks delivery and COD availability by PIN code at checkout", async function () {
    const items = [{ sku: "GUD-1KG", qty: 1 }];
    const ok = await client(server.baseUrl).post("/api/orders/quote", { items: items, postalCode: "226001" });
    assert.deepEqual(ok.json.delivery, { checked: true, serviceable: true, estimatedDays: 5 });
    const noCod = await client(server.baseUrl).post("/api/orders/quote", { items: items, postalCode: "110001" });
    assert.equal(noCod.json.cod.available, false);
    assert.match(noCod.json.cod.reason, /not available for this PIN/);

    const blocked = await client(server.baseUrl).post("/api/orders/create", {
      items: items, deliveryAddress: Object.assign({}, validAddress, { postalCode: "744301" }), billingAddress: validAddress, paymentMethod: "cod",
    });
    assert.equal(blocked.status, 422);
    assert.match(blocked.json.error, /cannot deliver to PIN code 744301/);
    const codBlocked = await client(server.baseUrl).post("/api/orders/create", {
      items: items, deliveryAddress: Object.assign({}, validAddress, { postalCode: "110001" }), billingAddress: validAddress, paymentMethod: "cod",
    });
    assert.equal(codBlocked.status, 422);
  });

  it("creates a shipment, then follows courier updates to delivery", async function () {
    const orderNumber = await codOrder();
    const created = await staff.client.post("/api/admin/orders/" + orderNumber + "/shipments");
    assert.equal(created.status, 201, created.text);
    assert.match(created.json.shipment.awb, /^MOCK/);
    assert.equal((await staff.client.post("/api/admin/orders/" + orderNumber + "/shipments")).status, 409, "one active shipment");
    let order = await server.db.one("SELECT status FROM orders WHERE order_number = $1", [orderNumber]);
    assert.equal(order.status, "processing");

    const id = created.json.shipment.id;
    assert.equal((await staff.client.post("/api/admin/shipments/" + id + "/simulate", { status: "in_transit" })).json.changed, true);
    order = await server.db.one("SELECT status FROM orders WHERE order_number = $1", [orderNumber]);
    assert.equal(order.status, "shipped");
    assert.ok(await lastEmail(server.db, validAddress.email, "order_shipped"));

    const stale = await staff.client.post("/api/admin/shipments/" + id + "/simulate", { status: "pickup_scheduled" });
    assert.equal(stale.json.changed, false, "late events never move a shipment backwards");

    await staff.client.post("/api/admin/shipments/" + id + "/simulate", { status: "delivered" });
    order = await server.db.one("SELECT status, payment_status FROM orders WHERE order_number = $1", [orderNumber]);
    assert.deepEqual(order, { status: "delivered", payment_status: "paid" }, "COD collected on delivery");
    const events = await staff.client.get("/api/admin/shipments/" + id + "/events");
    assert.equal(events.json.events.length, 3);

    const view = await client(server.baseUrl).get("/api/account/orders");
    assert.equal(view.status, 401);
  });

  it("flags returns to origin for attention", async function () {
    const orderNumber = await codOrder();
    const created = await staff.client.post("/api/admin/orders/" + orderNumber + "/shipments");
    await staff.client.post("/api/admin/shipments/" + created.json.shipment.id + "/simulate", { status: "in_transit" });
    await staff.client.post("/api/admin/shipments/" + created.json.shipment.id + "/simulate", { status: "rto" });
    const order = await server.db.one("SELECT needs_attention FROM orders WHERE order_number = $1", [orderNumber]);
    assert.equal(order.needs_attention, true);
  });

  it("cancels a shipment before pickup so a new one can be created", async function () {
    const orderNumber = await codOrder();
    const created = await staff.client.post("/api/admin/orders/" + orderNumber + "/shipments");
    assert.equal((await staff.client.post("/api/admin/orders/" + orderNumber + "/cancel", { reason: "x" })).status, 409, "shipment must be cancelled first");
    assert.equal((await staff.client.post("/api/admin/shipments/" + created.json.shipment.id + "/cancel")).status, 200);
    assert.equal((await staff.client.post("/api/admin/orders/" + orderNumber + "/shipments")).status, 201);
  });

  it("refuses to ship unconfirmed orders", async function () {
    const pending = await client(server.baseUrl).post("/api/orders/create", { items: [{ sku: "GUD-1KG", qty: 1 }], deliveryAddress: validAddress, billingAddress: validAddress });
    assert.equal((await staff.client.post("/api/admin/orders/" + pending.json.orderNumber + "/shipments")).status, 409);
  });
});

describe("courier status mapping", function () {
  it("maps common courier labels and only moves forward", function () {
    assert.equal(mapCourierStatus("PICKED UP"), "in_transit");
    assert.equal(mapCourierStatus("Out For Delivery"), "out_for_delivery");
    assert.equal(mapCourierStatus("DELIVERED"), "delivered");
    assert.equal(mapCourierStatus("UNDELIVERED"), "failed");
    assert.equal(mapCourierStatus("RTO INITIATED"), "rto");
    assert.equal(mapCourierStatus("Canceled"), "cancelled");
    assert.equal(mapCourierStatus("something new"), null);
    assert.equal(isAdvance("in_transit", "awb_assigned"), false);
    assert.equal(isAdvance("in_transit", "delivered"), true);
    assert.equal(isAdvance("delivered", "rto"), false);
  });
});

describe("Shiprocket adapter against a local stub (UNVERIFIED field names)", function () {
  let stub;
  let baseUrl;
  const seen = [];
  let logins = 0;
  let expireTokenOnce = false;
  before(async function () {
    stub = http.createServer(function (request, response) {
      let raw = "";
      request.on("data", function (chunk) { raw += chunk; });
      request.on("end", function () {
        const body = raw ? JSON.parse(raw) : {};
        const path = request.url.split("?")[0];
        seen.push([request.method, path, request.headers.authorization || "", body]);
        function send(status, payload) {
          response.writeHead(status, { "content-type": "application/json" });
          response.end(JSON.stringify(payload));
        }
        if (path === "/auth/login") {
          logins += 1;
          return body.email === "api@example.com" ? send(200, { token: "tok" + logins }) : send(401, { message: "bad" });
        }
        if (expireTokenOnce) {
          expireTokenOnce = false;
          return send(401, { message: "Token expired" });
        }
        if (path === "/courier/serviceability/") {
          const q = new URL("http://x" + request.url).searchParams;
          if (q.get("delivery_postcode") === "744301") return send(404, { message: "No courier available" });
          return send(200, { data: { available_courier_companies: [
            { courier_name: "Fast", freight_charge: 90, cod: 0, estimated_delivery_days: "2" },
            { courier_name: "Cheap", freight_charge: 60, cod: 1, estimated_delivery_days: "5" },
          ] } });
        }
        if (path === "/orders/create/adhoc") return send(200, { order_id: 111, shipment_id: 222, status: "NEW" });
        if (path === "/courier/assign/awb") return send(200, { awb_assign_status: 1, response: { data: { awb_code: "AWB999", courier_name: "Cheap" } } });
        if (path === "/courier/generate/pickup") return send(200, { pickup_status: 1 });
        if (path === "/courier/generate/label") return send(200, { label_created: 1, label_url: "https://example.test/label.pdf" });
        if (path === "/courier/track/awb/AWB999") {
          return send(200, { tracking_data: { track_url: "https://example.test/track/AWB999", shipment_track: [{ current_status: "OUT FOR DELIVERY" }],
            shipment_track_activities: [{ date: "2026-12-10 10:00:00", activity: "Out for delivery", location: "Lucknow", "sr-status-label": "OUT FOR DELIVERY" }] } });
        }
        if (path === "/orders/cancel") return send(200, { message: "cancelled" });
        send(404, { message: "unknown" });
      });
    });
    await new Promise(function (resolve) { stub.listen(0, "127.0.0.1", resolve); });
    baseUrl = "http://127.0.0.1:" + stub.address().port;
  });
  after(function () { if (stub) stub.close(); });

  function provider() {
    return createShiprocketProvider({
      baseUrl: baseUrl, email: "api@example.com", password: "secret", webhookToken: "hook-token-123", pickupLocation: "Primary",
      pickupPostalCode: function () { return "250001"; },
    });
  }

  it("logs in once, checks serviceability and picks the cheapest courier", async function () {
    const p = provider();
    const result = await p.checkServiceability({ deliveryPostalCode: "226001", cod: true, weightGrams: 1500 });
    assert.deepEqual(result, { serviceable: true, codAvailable: true, estimatedDays: 5, courierName: "Cheap" });
    const blocked = await p.checkServiceability({ deliveryPostalCode: "744301" });
    assert.equal(blocked.serviceable, false);
    assert.equal(seen.filter(function (s) { return s[1] === "/auth/login"; }).length, 1, "token reused");
    assert.equal(seen[seen.length - 1][2], "Bearer tok1");
  });

  it("creates the order, assigns an AWB, schedules pickup and fetches the label", async function () {
    seen.length = 0;
    const shipment = await provider().createShipment({
      orderNumber: "UPM000123", orderDate: new Date("2026-12-10T05:30:00Z"),
      shippingAddress: validAddress, billingAddress: validAddress,
      items: [{ name: "Gud (1kg)", sku: "GUD-1KG", quantity: 2, unitPricePaise: 16000, hsnCode: "" }],
      cod: true, collectPaise: 32000, weightGrams: 2150, package: { lengthCm: 20, breadthCm: 15, heightCm: 10 },
    });
    assert.deepEqual(shipment, {
      providerOrderId: "111", providerShipmentId: "222", awb: "AWB999", courierName: "Cheap", trackingUrl: "",
      labelUrl: "https://example.test/label.pdf", status: "pickup_scheduled",
    });
    const paths = seen.map(function (s) { return s[1]; });
    assert.deepEqual(paths.filter(function (p) { return p !== "/auth/login"; }), ["/orders/create/adhoc", "/courier/assign/awb", "/courier/generate/pickup", "/courier/generate/label"]);
    const order = seen.find(function (s) { return s[1] === "/orders/create/adhoc"; })[3];
    assert.equal(order.payment_method, "COD");
    assert.equal(order.sub_total, 320);
    assert.equal(order.weight, 2.15);
    assert.equal(order.billing_phone, "9876543210");
    assert.equal(order.order_date, "2026-12-10 11:00", "Indian time");
    assert.equal(order.order_items[0].selling_price, 160);
  });

  it("logs in again when the token has expired", async function () {
    const p = provider();
    await p.checkServiceability({ deliveryPostalCode: "226001" });
    const before = logins;
    expireTokenOnce = true;
    await p.checkServiceability({ deliveryPostalCode: "226001" });
    assert.equal(logins, before + 1);
  });

  it("reads tracking and validates webhook tokens", async function () {
    const p = provider();
    const tracking = await p.getTracking({ awb: "AWB999" });
    assert.equal(tracking.status, "out_for_delivery");
    assert.equal(tracking.trackingUrl, "https://example.test/track/AWB999");
    assert.equal(tracking.events[0].location, "Lucknow");

    const request = function (token, body) {
      return { get: function (name) { return name === "x-api-key" ? token : ""; }, body: body };
    };
    assert.throws(function () { p.parseWebhook(request("wrong-token-12", { awb: "AWB999" })); }, /Invalid webhook token/);
    assert.throws(function () { p.parseWebhook(request("", { awb: "AWB999" })); }, /Invalid webhook token/);
    const update = p.parseWebhook(request("hook-token-123", { awb: "AWB999", current_status: "DELIVERED", scans: [] }));
    assert.deepEqual(update, { awb: "AWB999", status: "delivered", events: [] });
  });

  it("reports login failures clearly", async function () {
    const p = createShiprocketProvider({ baseUrl: baseUrl, email: "wrong@example.com", password: "x", pickupPostalCode: function () { return "250001"; } });
    await assert.rejects(p.checkServiceability({ deliveryPostalCode: "226001" }), /Shiprocket login failed/);
  });
});
