"use strict";
// Database initialization, using the app's own connection wrapper. (The
// black-box tests use a separate connection, where foreign keys are off.)
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openDatabase, initializeDatabase } = require("../src/db");

describe("database initialization", function () {
  let dir;
  let db;

  before(async function () {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "upmithas-db-test-"));
    db = openDatabase(path.join(dir, "test.db"));
    await initializeDatabase(db);
  });
  after(async function () {
    if (db) await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("enables foreign-key enforcement on the app connection", async function () {
    assert.deepEqual(await db.get("PRAGMA foreign_keys"), { foreign_keys: 1 });
  });

  it("rejects a session for a user that does not exist", async function () {
    await assert.rejects(
      db.run("INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES ('hash-orphan', 999999, '2099-01-01 00:00:00')"),
      function (error) {
        assert.equal(error.code, "SQLITE_CONSTRAINT");
        assert.match(error.message, /FOREIGN KEY constraint failed/);
        return true;
      }
    );
    assert.equal(await db.get("SELECT * FROM auth_sessions WHERE token_hash = 'hash-orphan'"), undefined);
  });

  it("rejects an order linked to a user that does not exist", async function () {
    await assert.rejects(
      db.run(`INSERT INTO checkout_orders (razorpay_order_id, user_id, amount_paise, currency, status, items, delivery_address, billing_address)
              VALUES ('order_orphan', 999999, 100, 'INR', 'created', '[]', '{}', '{}')`),
      /FOREIGN KEY constraint failed/
    );
  });

  it("still allows guest orders without a user", async function () {
    await db.run(`INSERT INTO checkout_orders (razorpay_order_id, user_id, amount_paise, currency, status, items, delivery_address, billing_address)
                  VALUES ('order_guest', NULL, 100, 'INR', 'created', '[]', '{}', '{}')`);
  });

  it("deletes a user's sessions when the user is deleted", async function () {
    const user = await db.run("INSERT INTO users (name, email) VALUES ('Cascade', 'cascade@example.com')");
    await db.run("INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES ('hash-cascade', ?, '2099-01-01 00:00:00')", [user.lastID]);
    await db.run("DELETE FROM users WHERE id = ?", [user.lastID]);
    assert.equal(await db.get("SELECT * FROM auth_sessions WHERE token_hash = 'hash-cascade'"), undefined);
  });

  it("is safe to run again on an existing database", async function () {
    await initializeDatabase(db);
    assert.deepEqual(await db.get("PRAGMA foreign_keys"), { foreign_keys: 1 });
    assert.ok(await db.get("SELECT * FROM checkout_orders WHERE razorpay_order_id = 'order_guest'"));
  });

  it("control: a connection without the setting would accept the orphan row", async function () {
    // Shows the tests above detect a real difference, not a default.
    const other = openDatabase(path.join(dir, "test.db"));
    try {
      assert.deepEqual(await other.get("PRAGMA foreign_keys"), { foreign_keys: 0 });
      await other.run("INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES ('hash-unchecked', 999999, '2099-01-01 00:00:00')");
      await other.run("DELETE FROM auth_sessions WHERE token_hash = 'hash-unchecked'");
    } finally {
      await other.close();
    }
  });
});
