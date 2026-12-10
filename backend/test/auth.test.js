"use strict";
// Email verification, password reset, password change, sign-out everywhere and
// saved addresses. Emails are read from the outbox (never sent in tests).
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer, client, signUp, lastEmail, tokenFromEmail, uniqueEmail } = require("./helpers");

let server;
before(async function () { server = await startServer(); });
after(async function () { if (server) await server.stop(); });

describe("email verification", function () {
  it("sends a link on sign-up that verifies the email once", async function () {
    const { client: c, email } = await signUp(server.baseUrl, server.db);
    assert.equal((await c.get("/api/auth/me")).json.user.emailVerified, false);
    const message = await lastEmail(server.db, email, "verify_email");
    assert.ok(message, "verification email queued");
    assert.match(message.text_body, /^http:\/\/127\.0\.0\.1\/account\.html\?verify=/m);
    const token = tokenFromEmail(message, "verify");

    const anonymous = client(server.baseUrl);
    const verified = await anonymous.post("/api/auth/verify-email", { token: token });
    assert.equal(verified.status, 200);
    assert.equal(verified.json.user.emailVerified, true);
    assert.equal((await anonymous.post("/api/auth/verify-email", { token: token })).status, 400, "single use");
    assert.equal((await c.get("/api/auth/me")).json.user.emailVerified, true);
  });

  it("rejects bad and expired tokens, and old tokens after a resend", async function () {
    const { client: c, email } = await signUp(server.baseUrl, server.db);
    assert.equal((await c.post("/api/auth/verify-email", { token: "nope" })).status, 400);
    const first = tokenFromEmail(await lastEmail(server.db, email, "verify_email"), "verify");
    assert.equal((await c.post("/api/auth/resend-verification")).status, 200);
    const second = tokenFromEmail(await lastEmail(server.db, email, "verify_email"), "verify");
    assert.notEqual(first, second);
    assert.equal((await c.post("/api/auth/verify-email", { token: first })).status, 400, "superseded");
    await server.db.query("UPDATE auth_tokens SET expires_at = now() - interval '1 second' WHERE used_at IS NULL");
    assert.equal((await c.post("/api/auth/verify-email", { token: second })).status, 400, "expired");
  });
});

describe("password reset", function () {
  it("answers the same way whether or not the account exists", async function () {
    const unknown = await client(server.baseUrl).post("/api/auth/forgot-password", { email: uniqueEmail("ghost") });
    const { email } = await signUp(server.baseUrl, server.db);
    const known = await client(server.baseUrl).post("/api/auth/forgot-password", { email: email });
    assert.equal(unknown.status, 200);
    assert.deepEqual(unknown.json, known.json);
  });

  it("sets a new password, verifies the email and ends every other session", async function () {
    const { client: attacker, email } = await signUp(server.baseUrl, server.db, { password: "old-password-1" });
    await client(server.baseUrl).post("/api/auth/forgot-password", { email: email });
    const token = tokenFromEmail(await lastEmail(server.db, email, "reset_password"), "reset");
    assert.ok(token);

    const owner = client(server.baseUrl);
    assert.equal((await owner.post("/api/auth/reset-password", { token: token, password: "short" })).status, 400);
    const reset = await owner.post("/api/auth/reset-password", { token: token, password: "new-password-1" });
    assert.equal(reset.status, 200, reset.text);
    assert.equal(reset.json.user.emailVerified, true);
    assert.equal((await owner.get("/api/auth/me")).json.user.email, email, "signed in after reset");
    assert.deepEqual((await attacker.get("/api/auth/me")).json, { user: null }, "old sessions ended");
    assert.equal((await owner.post("/api/auth/reset-password", { token: token, password: "another-pass-1" })).status, 400, "single use");
    assert.equal((await client(server.baseUrl).post("/api/auth/login", { email: email, password: "old-password-1" })).status, 401);
    assert.equal((await client(server.baseUrl).post("/api/auth/login", { email: email, password: "new-password-1" })).status, 200);
  });

  it("expires reset links after an hour", async function () {
    const { email } = await signUp(server.baseUrl, server.db);
    await client(server.baseUrl).post("/api/auth/forgot-password", { email: email });
    const token = tokenFromEmail(await lastEmail(server.db, email, "reset_password"), "reset");
    const row = await server.db.one("SELECT expires_at - created_at AS lifetime FROM auth_tokens WHERE purpose = 'reset_password' ORDER BY id DESC LIMIT 1");
    assert.equal(row.lifetime.hours, 1);
    await server.db.query("UPDATE auth_tokens SET expires_at = now() - interval '1 second' WHERE purpose = 'reset_password'");
    assert.equal((await client(server.baseUrl).post("/api/auth/reset-password", { token: token, password: "new-password-1" })).status, 400);
  });
});

describe("signed-in account security", function () {
  it("changes the password with the current one and ends other sessions", async function () {
    const { client: c, email } = await signUp(server.baseUrl, server.db, { password: "first-password" });
    const other = client(server.baseUrl);
    await other.post("/api/auth/login", { email: email, password: "first-password" });
    assert.equal((await c.post("/api/auth/change-password", { currentPassword: "wrong-password", newPassword: "second-password" })).status, 401);
    const changed = await c.post("/api/auth/change-password", { currentPassword: "first-password", newPassword: "second-password" });
    assert.equal(changed.status, 200);
    assert.ok((await c.get("/api/auth/me")).json.user, "this session kept");
    assert.deepEqual((await other.get("/api/auth/me")).json, { user: null }, "other sessions ended");
    assert.equal((await client(server.baseUrl).post("/api/auth/login", { email: email, password: "second-password" })).status, 200);
  });

  it("signs out of every device", async function () {
    const { client: c, email } = await signUp(server.baseUrl, server.db);
    const other = client(server.baseUrl);
    await other.post("/api/auth/login", { email: email, password: "longpassword1" });
    assert.equal((await c.post("/api/auth/logout-all")).status, 200);
    assert.deepEqual((await c.get("/api/auth/me")).json, { user: null });
    assert.deepEqual((await other.get("/api/auth/me")).json, { user: null });
  });

  it("refuses sign-in to disabled accounts", async function () {
    const { email, client: c } = await signUp(server.baseUrl, server.db);
    await server.db.query("UPDATE users SET disabled_at = now() WHERE email = $1", [email]);
    assert.deepEqual((await c.get("/api/auth/me")).json, { user: null }, "existing session stops working");
    assert.equal((await client(server.baseUrl).post("/api/auth/login", { email: email, password: "longpassword1" })).status, 401);
  });

  it("saves business details with GSTIN validation", async function () {
    const { client: c } = await signUp(server.baseUrl, server.db);
    assert.equal((await c.put("/api/auth/profile", { name: "B", customerType: "business", companyName: "" })).status, 400);
    assert.equal((await c.put("/api/auth/profile", { name: "B", customerType: "business", companyName: "Sweet Co", gstin: "BADGSTIN" })).status, 400);
    const ok = await c.put("/api/auth/profile", { name: "B", customerType: "business", companyName: "Sweet Co", gstin: "09aaaca1234a1z5" });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.user.gstin, "09AAACA1234A1Z5");
    assert.equal(ok.json.user.customerType, "business");
  });
});

describe("saved addresses", function () {
  const address = { name: "Asha", phone: "9876543210", line1: "1 MG Road", city: "Lucknow", state: "Uttar Pradesh", postalCode: "226001" };

  it("creates, updates and deletes addresses, keeping one default", async function () {
    const { client: c } = await signUp(server.baseUrl, server.db);
    const first = await c.post("/api/account/addresses", address);
    assert.equal(first.status, 201, first.text);
    assert.equal(first.json.address.isDefault, true, "first address is the default");
    const second = await c.post("/api/account/addresses", Object.assign({}, address, { label: "Office", isDefault: true }));
    let list = (await c.get("/api/account/addresses")).json.addresses;
    assert.deepEqual(list.map(function (a) { return [a.id, a.isDefault]; }), [[second.json.address.id, true], [first.json.address.id, false]]);

    const updated = await c.put("/api/account/addresses/" + first.json.address.id, Object.assign({}, address, { city: "Kanpur" }));
    assert.equal(updated.json.address.city, "Kanpur");
    assert.equal((await c.post("/api/account/addresses", Object.assign({}, address, { postalCode: "012345" }))).status, 400);

    await c.delete("/api/account/addresses/" + second.json.address.id);
    list = (await c.get("/api/account/addresses")).json.addresses;
    assert.deepEqual(list.map(function (a) { return [a.id, a.isDefault]; }), [[first.json.address.id, true]], "default moves to the remaining address");
  });

  it("never exposes or changes another customer's addresses", async function () {
    const owner = await signUp(server.baseUrl, server.db);
    const saved = await owner.client.post("/api/account/addresses", address);
    const intruder = await signUp(server.baseUrl, server.db);
    assert.deepEqual((await intruder.client.get("/api/account/addresses")).json.addresses, []);
    assert.equal((await intruder.client.put("/api/account/addresses/" + saved.json.address.id, address)).status, 404);
    assert.equal((await intruder.client.delete("/api/account/addresses/" + saved.json.address.id)).status, 404);
  });
});
