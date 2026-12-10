"use strict";
// Phase 0 hardening: security headers, rate limits, JSON errors, production cookies.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer, client, uniqueEmail } = require("./helpers");

describe("security headers and API errors", function () {
  let server;
  before(async function () { server = await startServer(); });
  after(async function () { if (server) await server.stop(); });

  it("sends security headers and hides the framework", async function () {
    for (const page of ["/", "/api/products"]) {
      const response = await client(server.baseUrl).get(page);
      assert.equal(response.headers.get("x-powered-by"), null, page);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
      assert.equal(response.headers.get("cross-origin-opener-policy"), "same-origin-allow-popups");
      assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
      assert.equal(response.headers.get("strict-transport-security"), null, "HSTS only in production");
      const csp = response.headers.get("content-security-policy-report-only");
      assert.match(csp, /script-src [^;]*https:\/\/checkout\.razorpay\.com/);
      assert.match(csp, /frame-src [^;]*https:\/\/\*\.razorpay\.com/);
      assert.match(csp, /object-src 'none'/);
    }
  });

  it("answers unknown API routes with JSON 404", async function () {
    const response = await client(server.baseUrl).get("/api/nope");
    assert.equal(response.status, 404);
    assert.deepEqual(response.json, { error: "Not found." });
  });

  it("answers malformed and oversized JSON with JSON errors, not stack traces", async function () {
    const c = client(server.baseUrl);
    const malformed = await c.post("/api/auth/login", "{not json");
    assert.equal(malformed.status, 400);
    assert.deepEqual(malformed.json, { error: "The request body is not valid JSON." });
    assert.doesNotMatch(malformed.text, /at |node_modules/);

    const large = await c.post("/api/wholesale", { message: "x".repeat(40000) });
    assert.equal(large.status, 413);
    assert.deepEqual(large.json, { error: "The request is too large." });
  });
});

describe("rate limits", function () {
  let server;
  before(async function () { server = await startServer({ RATE_LIMIT_MULTIPLIER: "1" }); });
  after(async function () { if (server) await server.stop(); });

  it("blocks an account after 5 failed sign-ins without affecting other accounts", async function () {
    const owner = client(server.baseUrl);
    const email = uniqueEmail("target");
    assert.equal((await owner.post("/api/auth/signup", { name: "T", email: email, password: "longpassword1" })).status, 201);

    const attacker = client(server.baseUrl);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const response = await attacker.post("/api/auth/login", { email: email, password: "wrong-password" });
      assert.equal(response.status, 401, "attempt " + attempt);
    }
    const blocked = await attacker.post("/api/auth/login", { email: email.toUpperCase(), password: "longpassword1" });
    assert.equal(blocked.status, 429, "even the right password is refused while blocked");
    assert.match(blocked.json.error, /Too many attempts/);
    assert.ok(blocked.headers.get("retry-after"));

    const other = await attacker.post("/api/auth/login", { email: uniqueEmail("other"), password: "wrong-password" });
    assert.equal(other.status, 401, "other accounts are unaffected");
  });

  it("does not count successful sign-ins against the account", async function () {
    const c = client(server.baseUrl);
    const email = uniqueEmail("regular");
    // Signup limit is 10/hour per IP: the first test used 1.
    assert.equal((await c.post("/api/auth/signup", { name: "R", email: email, password: "longpassword1" })).status, 201);
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      assert.equal((await c.post("/api/auth/login", { email: email, password: "longpassword1" })).status, 200, "attempt " + attempt);
    }
  });

  it("limits sign-in attempts per IP address", async function () {
    // 20 per 15 minutes per IP; earlier tests in this suite used 13.
    const c = client(server.baseUrl);
    let status;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      status = (await c.post("/api/auth/login", { email: uniqueEmail("spray"), password: "wrong-password" })).status;
      if (status === 429) break;
    }
    assert.equal(status, 429);
  });

  it("limits wholesale enquiries per IP address", async function () {
    const c = client(server.baseUrl);
    const enquiry = { name: "P", company: "C", email: "p@example.com", requirement: "50-100" };
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      assert.equal((await c.post("/api/wholesale", enquiry)).status, 201, "attempt " + attempt);
    }
    assert.equal((await c.post("/api/wholesale", enquiry)).status, 429);
  });
});

describe("production mode", function () {
  let server;
  before(async function () {
    server = await startServer({
      NODE_ENV: "production", RATE_LIMIT_MULTIPLIER: "100", PUBLIC_BASE_URL: "https://shop.example.test",
      EMAIL_TRANSPORT: "smtp", SMTP_HOST: "smtp.example.test", EMAIL_FROM: "shop@example.test",
    });
  });
  after(async function () { if (server) await server.stop(); });

  it("sets Secure session cookies and HSTS", async function () {
    const c = client(server.baseUrl);
    const signup = await c.post("/api/auth/signup", { name: "P", email: uniqueEmail(), password: "longpassword1" });
    assert.equal(signup.status, 201);
    assert.match(signup.setCookie, /; Secure/);
    assert.match(signup.headers.get("strict-transport-security"), /max-age=15552000/);
  });

  it("ignores RATE_LIMIT_MULTIPLIER in production", async function () {
    const c = client(server.baseUrl);
    const email = uniqueEmail("prod");
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await c.post("/api/auth/login", { email: email, password: "wrong-password" });
    }
    assert.equal((await c.post("/api/auth/login", { email: email, password: "wrong-password" })).status, 429);
  });
});

describe("static file caching", function () {
  let server;
  before(async function () { server = await startServer(); });
  after(async function () { if (server) await server.stop(); });

  it("caches images for a week and revalidates pages and scripts", async function () {
    const c = client(server.baseUrl);
    assert.equal((await c.get("/images/gud.png")).headers.get("cache-control"), "public, max-age=604800");
    assert.equal((await c.get("/shop.html")).headers.get("cache-control"), "no-cache");
    assert.equal((await c.get("/main.js")).headers.get("cache-control"), "no-cache");
    assert.equal((await c.get("/api/products")).headers.get("cache-control"), "no-cache");
  });
});
