"use strict";
// Google sign-in account linking with a fake Google token verifier (MOCK: no
// request to Google; no test-only code path in the server).
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer, client, uniqueEmail } = require("./helpers");

const clientId = "test-client-id.apps.googleusercontent.com";
async function fakeVerifier(credential, audience) {
  assert.equal(audience, clientId);
  if (credential === "invalid") throw new Error("bad token");
  return JSON.parse(credential);
}
function googleCredential(claims) {
  return JSON.stringify(Object.assign({ email_verified: true, name: "Google User" }, claims));
}

let server;
before(async function () {
  server = await startServer({ GOOGLE_CLIENT_ID: clientId }, { services: { verifyGoogleCredential: fakeVerifier } });
});
after(async function () { if (server) await server.stop(); });

describe("Google sign-in", function () {
  it("rejects invalid tokens and unverified Google emails", async function () {
    const c = client(server.baseUrl);
    assert.equal((await c.post("/api/auth/google", { credential: "invalid" })).status, 401);
    const unverified = await c.post("/api/auth/google", { credential: googleCredential({ sub: "g-unverified", email: uniqueEmail(), email_verified: false }) });
    assert.equal(unverified.status, 401);
  });

  it("creates a new verified account and finds it again by Google ID", async function () {
    const email = uniqueEmail("newgoogle");
    const response = await client(server.baseUrl).post("/api/auth/google", { credential: googleCredential({ sub: "g-new", email: email }) });
    assert.equal(response.status, 200);
    assert.equal(response.json.user.emailVerified, true);
    assert.equal(response.json.user.hasPassword, false);
    const again = await client(server.baseUrl).post("/api/auth/google", { credential: googleCredential({ sub: "g-new", email: "changed-" + email }) });
    assert.equal(again.json.user.id, response.json.user.id);
  });

  it("blocks account pre-hijacking: an unverified password account loses its password and sessions", async function () {
    const victimEmail = uniqueEmail("victim");
    const attacker = client(server.baseUrl);
    const signup = await attacker.post("/api/auth/signup", { name: "Attacker", email: victimEmail, password: "attacker-password" });
    assert.equal(signup.status, 201);

    const victim = client(server.baseUrl);
    const google = await victim.post("/api/auth/google", { credential: googleCredential({ sub: "g-victim", email: victimEmail }) });
    assert.equal(google.status, 200);
    assert.equal(google.json.user.id, signup.json.user.id);
    assert.equal(google.json.passwordRemoved, true);

    assert.deepEqual((await attacker.get("/api/auth/me")).json, { user: null }, "attacker session revoked");
    assert.equal((await client(server.baseUrl).post("/api/auth/login", { email: victimEmail, password: "attacker-password" })).status, 401);
    assert.equal((await victim.get("/api/auth/me")).json.user.email, victimEmail.toLowerCase());
  });

  it("keeps the password and sessions of an account whose email was verified", async function () {
    const email = uniqueEmail("verified");
    const owner = client(server.baseUrl);
    await owner.post("/api/auth/signup", { name: "Owner", email: email, password: "owner-password" });
    await server.db.query("UPDATE users SET email_verified_at = now() WHERE email = $1", [email.toLowerCase()]);
    const google = await client(server.baseUrl).post("/api/auth/google", { credential: googleCredential({ sub: "g-verified", email: email }) });
    assert.equal(google.json.passwordRemoved, false);
    assert.equal((await owner.get("/api/auth/me")).json.user.email, email.toLowerCase());
    assert.equal((await client(server.baseUrl).post("/api/auth/login", { email: email, password: "owner-password" })).status, 200);
  });

  it("refuses to link an email already linked to a different Google account", async function () {
    const email = uniqueEmail("linked");
    await client(server.baseUrl).post("/api/auth/google", { credential: googleCredential({ sub: "g-first", email: email }) });
    const other = await client(server.baseUrl).post("/api/auth/google", { credential: googleCredential({ sub: "g-second", email: email }) });
    assert.equal(other.status, 409);
  });

  it("refuses disabled accounts", async function () {
    const email = uniqueEmail("disabled");
    await client(server.baseUrl).post("/api/auth/google", { credential: googleCredential({ sub: "g-disabled", email: email }) });
    await server.db.query("UPDATE users SET disabled_at = now() WHERE email = $1", [email.toLowerCase()]);
    const response = await client(server.baseUrl).post("/api/auth/google", { credential: googleCredential({ sub: "g-disabled", email: email }) });
    assert.equal(response.status, 403);
  });
});
