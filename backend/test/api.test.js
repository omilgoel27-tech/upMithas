"use strict";
// Regression tests for behaviour that existed at baseline c706968.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer, client, dbRun, validAddress, uniqueEmail } = require("./helpers");

let server;
before(async function () { server = await startServer(); });
after(async function () { if (server) await server.stop(); });

describe("static site", function () {
  for (const page of ["/", "/index.html", "/shop.html", "/wholesale.html", "/heritage.html", "/account.html", "/main.js", "/images/gud.png"]) {
    it("serves " + page, async function () {
      const response = await client(server.baseUrl).get(page);
      assert.equal(response.status, 200);
    });
  }

  it("returns 404 for unknown files", async function () {
    const response = await client(server.baseUrl).get("/does-not-exist.html");
    assert.equal(response.status, 404);
  });

  it("does not serve backend files", async function () {
    for (const file of ["/server.js", "/../backend/server.js", "/package.json", "/.env"]) {
      const response = await client(server.baseUrl).get(file);
      assert.equal(response.status, 404, file);
    }
  });
});

describe("catalogue", function () {
  it("lists products with variants and server prices", async function () {
    const response = await client(server.baseUrl).get("/api/products");
    assert.equal(response.status, 200);
    const names = response.json.products.map(function (product) { return product.name; });
    assert.deepEqual(names, ["Classic Gud Blocks", "Pure Shakar Powder", "Desi Khand"]);
    for (const product of response.json.products) {
      assert.ok(product.category);
      assert.ok(product.variants.some(function (variant) { return variant.size === "1kg" && variant.price === 160; }));
    }
  });
});

describe("customer accounts", function () {
  it("reports Google sign-in as unconfigured without a client ID", async function () {
    const c = client(server.baseUrl);
    assert.deepEqual((await c.get("/api/auth/config")).json, { googleClientId: "" });
    const google = await c.post("/api/auth/google", { credential: "x" });
    assert.equal(google.status, 503);
  });

  it("returns no user when signed out", async function () {
    const response = await client(server.baseUrl).get("/api/auth/me");
    assert.equal(response.status, 200);
    assert.deepEqual(response.json, { user: null });
  });

  it("validates sign-up input", async function () {
    const c = client(server.baseUrl);
    assert.equal((await c.post("/api/auth/signup", { name: "A", email: "bad", password: "longpassword1" })).status, 400);
    assert.equal((await c.post("/api/auth/signup", { name: "A", email: uniqueEmail(), password: "short" })).status, 400);
    assert.equal((await c.post("/api/auth/signup", { email: uniqueEmail(), password: "longpassword1" })).status, 400);
    assert.equal((await c.post("/api/auth/signup", [])).status, 400);
  });

  it("signs up, keeps the session, signs out and signs back in", async function () {
    const c = client(server.baseUrl);
    const email = uniqueEmail("Signup");
    const signup = await c.post("/api/auth/signup", { name: "  Asha  ", email: email, password: "longpassword1" });
    assert.equal(signup.status, 201);
    assert.equal(signup.json.user.name, "Asha");
    assert.equal(signup.json.user.email, email.toLowerCase());
    assert.equal(signup.json.user.password_hash, undefined);
    assert.equal(signup.json.user.password_salt, undefined);
    assert.match(signup.setCookie, /^upmithas_session=[A-Za-z0-9_-]{43};/);
    assert.match(signup.setCookie, /HttpOnly/);
    assert.match(signup.setCookie, /SameSite=Lax/);
    assert.doesNotMatch(signup.setCookie, /Secure/, "Secure is only added in production");

    const me = await c.get("/api/auth/me");
    assert.equal(me.json.user.email, email.toLowerCase());

    const duplicate = await client(server.baseUrl).post("/api/auth/signup", { name: "B", email: email.toUpperCase(), password: "longpassword1" });
    assert.equal(duplicate.status, 409);

    const oldCookie = c.cookie;
    const logout = await c.post("/api/auth/logout");
    assert.equal(logout.status, 200);
    assert.match(logout.setCookie, /Max-Age=0/);
    const stale = client(server.baseUrl);
    stale.cookie = oldCookie;
    assert.deepEqual((await stale.get("/api/auth/me")).json, { user: null }, "old session is revoked");

    const wrong = await c.post("/api/auth/login", { email: email, password: "wrongpassword" });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.json.error, "Email or password is incorrect.");
    const unknown = await c.post("/api/auth/login", { email: uniqueEmail("nobody"), password: "longpassword1" });
    assert.equal(unknown.status, 401);
    assert.equal(unknown.json.error, wrong.json.error, "same message for unknown email");

    const login = await c.post("/api/auth/login", { email: email.toUpperCase(), password: "longpassword1" });
    assert.equal(login.status, 200);
    assert.equal((await c.get("/api/auth/me")).json.user.email, email.toLowerCase());
  });

  it("ignores malformed session cookies", async function () {
    const c = client(server.baseUrl);
    c.cookie = "upmithas_session=not-a-real-token";
    assert.deepEqual((await c.get("/api/auth/me")).json, { user: null });
  });

  it("updates the profile only when signed in and with valid data", async function () {
    const anonymous = await client(server.baseUrl).put("/api/auth/profile", { name: "X" });
    assert.equal(anonymous.status, 401);

    const c = client(server.baseUrl);
    await c.post("/api/auth/signup", { name: "Ravi", email: uniqueEmail(), password: "longpassword1" });
    assert.equal((await c.put("/api/auth/profile", { name: "Ravi", postalCode: "12345" })).status, 400);
    assert.equal((await c.put("/api/auth/profile", { name: "Ravi", phone: "abc" })).status, 400);
    assert.equal((await c.put("/api/auth/profile", { name: "" })).status, 400);

    const update = await c.put("/api/auth/profile", {
      name: "Ravi Kumar", phone: "+91 98765 43210", address: "1 Road", city: "Kanpur", state: "Uttar Pradesh", postalCode: "208001",
    });
    assert.equal(update.status, 200);
    assert.deepEqual(
      Object.assign({}, update.json.user, { id: 0, email: "" }),
      { id: 0, email: "", name: "Ravi Kumar", phone: "+91 98765 43210", address: "1 Road", city: "Kanpur", state: "Uttar Pradesh", postalCode: "208001" }
    );
  });

  it("lists only the signed-in customer's orders", async function () {
    assert.equal((await client(server.baseUrl).get("/api/account/orders")).status, 401);

    const c = client(server.baseUrl);
    const signup = await c.post("/api/auth/signup", { name: "Meera", email: uniqueEmail(), password: "longpassword1" });
    assert.deepEqual((await c.get("/api/account/orders")).json, { orders: [] });

    const items = [{ name: "Desi Khand", size: "1kg", qty: 2, unitPrice: 160 }];
    const address = JSON.stringify(validAddress);
    await dbRun(server.databasePath,
      `INSERT INTO checkout_orders (razorpay_order_id, user_id, amount_paise, currency, status, items, delivery_address, billing_address)
       VALUES (?, ?, 32000, 'INR', 'created', ?, ?, ?)`,
      ["order_mine_" + signup.json.user.id, signup.json.user.id, JSON.stringify(items), address, address]);
    await dbRun(server.databasePath,
      `INSERT INTO checkout_orders (razorpay_order_id, user_id, amount_paise, currency, status, items, delivery_address, billing_address)
       VALUES (?, NULL, 16000, 'INR', 'created', ?, ?, ?)`,
      ["order_guest_" + signup.json.user.id, JSON.stringify(items), address, address]);

    const orders = (await c.get("/api/account/orders")).json.orders;
    assert.equal(orders.length, 1);
    assert.equal(orders[0].orderId, "order_mine_" + signup.json.user.id);
    assert.equal(orders[0].amount, 32000);
    assert.equal(orders[0].status, "created");
    assert.deepEqual(orders[0].items, items);
  });
});

describe("wholesale enquiries", function () {
  const valid = { name: "Priya", company: "Sweet Co", email: "Buyer@Example.com", phone: "+91 98765 43210", requirement: "101-500", message: "Need samples" };

  it("stores a valid enquiry", async function () {
    const response = await client(server.baseUrl).post("/api/wholesale", valid);
    assert.equal(response.status, 201);
    assert.equal(response.json.success, true);
    assert.ok(Number.isInteger(response.json.leadId));
  });

  it("rejects invalid enquiries", async function () {
    const c = client(server.baseUrl);
    for (const change of [{ requirement: "5" }, { email: "bad" }, { phone: "abc" }, { company: "" }, { name: undefined }]) {
      const response = await c.post("/api/wholesale", Object.assign({}, valid, change));
      assert.equal(response.status, 400, JSON.stringify(change));
      assert.ok(response.json.error);
    }
  });
});

describe("PIN code lookup", function () {
  it("rejects invalid PIN codes without calling the lookup service", async function () {
    for (const pin of ["12345", "abcdef", "1234567"]) {
      const response = await client(server.baseUrl).get("/api/postal-codes/" + pin);
      assert.equal(response.status, 400, pin);
    }
  });
});

describe("checkout without payment credentials", function () {
  const items = [{ name: "Desi Khand", size: "1kg", qty: 2 }];

  it("validates the cart and addresses before anything else", async function () {
    const c = client(server.baseUrl);
    const cases = [
      { items: [], deliveryAddress: validAddress, billingAddress: validAddress },
      { items: [{ name: "Unknown", size: "1kg", qty: 1 }], deliveryAddress: validAddress, billingAddress: validAddress },
      { items: [{ name: "Desi Khand", size: "5kg", qty: 1 }], deliveryAddress: validAddress, billingAddress: validAddress },
      { items: [{ name: "Desi Khand", size: "1kg", qty: 0 }], deliveryAddress: validAddress, billingAddress: validAddress },
      { items: [{ name: "Desi Khand", size: "1kg", qty: 100 }], deliveryAddress: validAddress, billingAddress: validAddress },
      { items: [{ name: "Desi Khand", size: "1kg", qty: 1.5 }], deliveryAddress: validAddress, billingAddress: validAddress },
      { items: items, deliveryAddress: Object.assign({}, validAddress, { postalCode: "2260" }), billingAddress: validAddress },
      { items: items, deliveryAddress: Object.assign({}, validAddress, { phone: "123" }), billingAddress: validAddress },
      { items: items, deliveryAddress: validAddress },
    ];
    for (const body of cases) {
      const response = await c.post("/api/orders/create", body);
      assert.equal(response.status, 400, JSON.stringify(body).slice(0, 120));
    }
  });

  it("reports payments as unconfigured", async function () {
    const c = client(server.baseUrl);
    const create = await c.post("/api/orders/create", { items: items, deliveryAddress: validAddress, billingAddress: validAddress });
    assert.equal(create.status, 503);
    const verify = await c.post("/api/orders/verify", { orderId: "order_x", paymentId: "pay_x", signature: "0".repeat(64) });
    assert.equal(verify.status, 503);
  });
});
