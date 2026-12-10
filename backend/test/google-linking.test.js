"use strict";
// Google sign-in account linking, run in-process with a fake Google token
// verifier (no request to Google; no test-only code path in the server).
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadConfig } = require("../src/config");
const { openDatabase, initializeDatabase } = require("../src/db");
const { createApp } = require("../src/app");
const { client, uniqueEmail } = require("./helpers");

let dir;
let db;
let server;
let baseUrl;
// Fake verifier: the "credential" is a JSON string of the claims to return.
async function fakeVerifier(credential, clientId) {
  assert.equal(clientId, "test-client-id.apps.googleusercontent.com");
  if (credential === "invalid") throw new Error("bad token");
  return JSON.parse(credential);
}
function googleCredential(claims) {
  return JSON.stringify(Object.assign({ email_verified: true, name: "Google User" }, claims));
}

before(async function () {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "upmithas-google-"));
  const config = loadConfig({ DATABASE_PATH: path.join(dir, "test.db"), GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com", RATE_LIMIT_MULTIPLIER: "100" });
  db = openDatabase(config.databasePath);
  await initializeDatabase(db);
  const app = createApp({ config: config, db: db, razorpay: null, verifyGoogleCredential: fakeVerifier });
  await new Promise(function (resolve) { server = app.listen(0, "127.0.0.1", resolve); });
  baseUrl = "http://127.0.0.1:" + server.address().port;
});
after(async function () {
  if (server) await new Promise(function (resolve) { server.close(resolve); });
  if (db) await db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("Google sign-in", function () {
  it("rejects invalid tokens and unverified Google emails", async function () {
    const c = client(baseUrl);
    assert.equal((await c.post("/api/auth/google", { credential: "invalid" })).status, 401);
    const unverified = await c.post("/api/auth/google", { credential: googleCredential({ sub: "g-unverified", email: uniqueEmail(), email_verified: false }) });
    assert.equal(unverified.status, 401);
  });

  it("creates a new verified account", async function () {
    const email = uniqueEmail("newgoogle");
    const c = client(baseUrl);
    const response = await c.post("/api/auth/google", { credential: googleCredential({ sub: "g-new", email: email }) });
    assert.equal(response.status, 200);
    assert.equal(response.json.user.email, email.toLowerCase());
    const row = await db.get("SELECT google_sub, email_verified_at, password_hash FROM users WHERE email = ?", [email.toLowerCase()]);
    assert.equal(row.google_sub, "g-new");
    assert.ok(row.email_verified_at);
    assert.equal(row.password_hash, null);
    // Signing in again finds the same account by Google ID.
    const again = await client(baseUrl).post("/api/auth/google", { credential: googleCredential({ sub: "g-new", email: email }) });
    assert.equal(again.json.user.id, response.json.user.id);
  });

  it("blocks account pre-hijacking: an unverified password account loses its password and sessions when the real email owner signs in with Google", async function () {
    const victimEmail = uniqueEmail("victim");
    const attacker = client(baseUrl);
    const signup = await attacker.post("/api/auth/signup", { name: "Attacker", email: victimEmail, password: "attacker-password" });
    assert.equal(signup.status, 201);
    assert.equal((await attacker.get("/api/auth/me")).json.user.email, victimEmail.toLowerCase());

    const victim = client(baseUrl);
    const google = await victim.post("/api/auth/google", { credential: googleCredential({ sub: "g-victim", email: victimEmail }) });
    assert.equal(google.status, 200);
    assert.equal(google.json.user.id, signup.json.user.id);

    assert.deepEqual((await attacker.get("/api/auth/me")).json, { user: null }, "attacker session revoked");
    const login = await client(baseUrl).post("/api/auth/login", { email: victimEmail, password: "attacker-password" });
    assert.equal(login.status, 401, "attacker password no longer works");
    assert.equal((await victim.get("/api/auth/me")).json.user.email, victimEmail.toLowerCase());
  });

  it("keeps the password of an account whose email was already verified", async function () {
    const email = uniqueEmail("verified");
    const owner = client(baseUrl);
    await owner.post("/api/auth/signup", { name: "Owner", email: email, password: "owner-password" });
    await db.run("UPDATE users SET email_verified_at = CURRENT_TIMESTAMP WHERE email = ?", [email.toLowerCase()]);

    const google = await client(baseUrl).post("/api/auth/google", { credential: googleCredential({ sub: "g-verified", email: email }) });
    assert.equal(google.status, 200);
    assert.equal((await owner.get("/api/auth/me")).json.user.email, email.toLowerCase(), "existing session kept");
    assert.equal((await client(baseUrl).post("/api/auth/login", { email: email, password: "owner-password" })).status, 200);
  });

  it("refuses to link an email already linked to a different Google account", async function () {
    const email = uniqueEmail("linked");
    await client(baseUrl).post("/api/auth/google", { credential: googleCredential({ sub: "g-first", email: email }) });
    const other = await client(baseUrl).post("/api/auth/google", { credential: googleCredential({ sub: "g-second", email: email }) });
    assert.equal(other.status, 409);
  });
});
