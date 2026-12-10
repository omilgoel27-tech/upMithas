"use strict";
// Shared test helpers. Each test file starts the app in-process against its
// own freshly migrated PostgreSQL database (see test/run.mjs). External
// services are replaced by fakes; nothing contacts Razorpay, Google,
// Shiprocket, India Post or a mail server.
const crypto = require("node:crypto");
const { loadConfig } = require("../src/config");
const { createApp, createServices } = require("../src/app");
const { seedDemoCatalog } = require("../src/db/demo-catalog");
const { createTestDatabase } = require("./support/database");

const silentLogger = (function () {
  const noop = function () {};
  // TEST_LOG=1 prints warnings and errors while debugging tests.
  const print = process.env.TEST_LOG ? function (obj, msg) { console.error("[log]", msg || "", obj && obj.err ? obj.err.stack || obj.err : obj); } : noop;
  const logger = { trace: noop, debug: noop, info: noop, warn: print, error: print, fatal: print };
  logger.child = function () { return logger; };
  return logger;
})();

// A stand-in for the Razorpay SDK client (MOCK: no network calls).
function createFakeRazorpay(keySecret) {
  let counter = 0;
  const fake = {
    keyId: "rzp_test_fake",
    keySecret: keySecret || "test_secret_not_real",
    createdOrders: [],
    paymentsByOrder: {},
    refunds: [],
    failNextOrderCreate: false,
    failNextRefund: false,
    client: {
      orders: {
        async create(params) {
          if (fake.failNextOrderCreate) {
            fake.failNextOrderCreate = false;
            throw { statusCode: 502, error: { description: "Simulated Razorpay outage" } };
          }
          counter += 1;
          const order = { id: "order_fake" + Date.now().toString(36) + counter, amount: params.amount, currency: params.currency, receipt: params.receipt };
          fake.createdOrders.push(order);
          return order;
        },
        async fetchPayments(orderId) {
          return { items: fake.paymentsByOrder[orderId] || [] };
        },
      },
      payments: {
        async refund(paymentId, params) {
          if (fake.failNextRefund) {
            fake.failNextRefund = false;
            throw { statusCode: 400, error: { description: "Simulated refund failure" } };
          }
          counter += 1;
          const refund = { id: "rfnd_fake" + counter, payment_id: paymentId, amount: params.amount, status: "processed" };
          fake.refunds.push(refund);
          return refund;
        },
      },
    },
    signature(orderId, paymentId) {
      return crypto.createHmac("sha256", fake.keySecret).update(orderId + "|" + paymentId).digest("hex");
    },
  };
  return fake;
}

// Starts the app. `env` is applied over a test baseline; `options` can
// override services (razorpay: "fake" | null | object, seed: false, ...).
async function startServer(env, options) {
  options = options || {};
  const testDb = await createTestDatabase();
  const config = loadConfig(Object.assign({
    NODE_ENV: "test",
    DATABASE_URL: testDb.url,
    RATE_LIMIT_MULTIPLIER: "100",
    PUBLIC_BASE_URL: "http://127.0.0.1",
    APP_SECRET: "test-app-secret-test-app-secret-0123456789",
  }, env || {}));
  if (options.seed !== false) await seedDemoCatalog(testDb.db, { stock: options.stock });

  const razorpay = options.razorpay === "fake" ? createFakeRazorpay(options.razorpaySecret) : options.razorpay === undefined ? null : options.razorpay;
  const services = createServices(Object.assign({
    config: config,
    db: testDb.db,
    logger: silentLogger,
    razorpay: razorpay,
  }, options.services || {}));
  const app = createApp(services);
  const server = await new Promise(function (resolve) {
    const s = app.listen(0, "127.0.0.1", function () { resolve(s); });
  });
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  return {
    baseUrl: baseUrl,
    db: testDb.db,
    services: services,
    razorpay: razorpay,
    config: config,
    async stop() {
      await new Promise(function (resolve) { server.close(resolve); server.closeAllConnections(); });
      await testDb.drop();
    },
  };
}

// Small fetch wrapper that keeps a cookie jar per "client".
function client(baseUrl) {
  let cookie = "";
  return {
    get cookie() { return cookie; },
    set cookie(value) { cookie = value; },
    async request(method, urlPath, body, extraHeaders) {
      const headers = Object.assign({}, extraHeaders || {});
      if (cookie) headers.cookie = cookie;
      let payload;
      if (body !== undefined) {
        headers["content-type"] = headers["content-type"] || "application/json";
        payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
      }
      const response = await fetch(baseUrl + urlPath, { method: method, headers: headers, body: payload, redirect: "manual" });
      const setCookie = response.headers.get("set-cookie");
      if (setCookie) {
        const pair = setCookie.split(";")[0];
        cookie = pair.endsWith("=") ? "" : pair;
      }
      const text = await response.text();
      let json;
      try { json = JSON.parse(text); } catch (_error) { json = undefined; }
      return { status: response.status, headers: response.headers, setCookie: setCookie, text: text, json: json };
    },
    get(urlPath, headers) { return this.request("GET", urlPath, undefined, headers); },
    post(urlPath, body, headers) { return this.request("POST", urlPath, body === undefined ? {} : body, headers); },
    put(urlPath, body, headers) { return this.request("PUT", urlPath, body, headers); },
    patch(urlPath, body, headers) { return this.request("PATCH", urlPath, body, headers); },
    delete(urlPath, headers) { return this.request("DELETE", urlPath, undefined, headers); },
  };
}

const validAddress = Object.freeze({
  name: "Test Customer",
  email: "customer@example.com",
  phone: "9876543210",
  address: "12 Test Street",
  city: "Lucknow",
  state: "Uttar Pradesh",
  postalCode: "226001",
});

let emailCounter = 0;
function uniqueEmail(prefix) {
  emailCounter += 1;
  return (prefix || "user") + "." + process.pid + "." + Date.now() + "." + emailCounter + "@example.com";
}

// Signs up a user and returns { client, user }. Optionally verifies the email
// and sets a role directly in the database.
async function signUp(baseUrl, db, options) {
  options = options || {};
  const c = client(baseUrl);
  const email = options.email || uniqueEmail(options.prefix || "user");
  const response = await c.post("/api/auth/signup", { name: options.name || "Test User", email: email, password: options.password || "longpassword1" });
  if (response.status !== 201) throw new Error("Sign-up failed: " + response.text);
  if (options.verified || options.role) await db.query("UPDATE users SET email_verified_at = now() WHERE id = $1", [response.json.user.id]);
  if (options.role) await db.query("UPDATE users SET role = $2 WHERE id = $1", [response.json.user.id, options.role]);
  return { client: c, user: response.json.user, email: email.toLowerCase() };
}

// Latest queued email to an address (emails are never actually sent in tests).
async function lastEmail(db, to, template) {
  return db.one(
    "SELECT * FROM email_outbox WHERE to_email = $1 AND ($2::text IS NULL OR template = $2) ORDER BY id DESC LIMIT 1",
    [to, template || null]
  );
}

function tokenFromEmail(email, param) {
  const match = new RegExp("[?&]" + param + "=([A-Za-z0-9_-]+)").exec(email.text_body);
  return match && match[1];
}

async function stockOf(db, sku) {
  return db.one("SELECT i.on_hand, i.reserved FROM inventory i JOIN product_variants v ON v.id = i.variant_id WHERE v.sku = $1", [sku]);
}

module.exports = {
  startServer,
  client,
  createFakeRazorpay,
  validAddress,
  uniqueEmail,
  signUp,
  lastEmail,
  tokenFromEmail,
  stockOf,
  silentLogger,
};
