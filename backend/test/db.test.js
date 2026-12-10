"use strict";
// Database schema guarantees and the inventory service, on PostgreSQL.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { createTestDatabase } = require("./support/database");
const { migrate } = require("../src/db/migrate");
const { seedDemoCatalog } = require("../src/db/demo-catalog");
const inventory = require("../src/services/inventory");

let testDb;
let db;
let variants;
before(async function () {
  testDb = await createTestDatabase();
  db = testDb.db;
  variants = await seedDemoCatalog(db, { stock: 10 });
});
after(async function () { if (testDb) await testDb.drop(); });

describe("migrations", function () {
  it("are recorded and safe to run again", async function () {
    assert.deepEqual(await migrate(db), []);
    const rows = await db.many("SELECT version FROM schema_migrations ORDER BY version");
    assert.ok(rows.some(function (r) { return r.version === "0001_initial.sql"; }));
  });
});

describe("schema constraints", function () {
  it("rejects rows pointing at missing records", async function () {
    await assert.rejects(db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('x', 999999, now())"), /foreign key/);
  });

  it("cascades a deleted user's sessions", async function () {
    const user = await db.one("INSERT INTO users (name, email) VALUES ('C', 'cascade@example.com') RETURNING id");
    await db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('cascade', $1, now() + interval '1 day')", [user.id]);
    await db.query("DELETE FROM users WHERE id = $1", [user.id]);
    assert.equal(await db.one("SELECT 1 FROM sessions WHERE token_hash = 'cascade'"), undefined);
  });

  it("stores emails in lower case only and keeps them unique", async function () {
    await assert.rejects(db.query("INSERT INTO users (name, email) VALUES ('U', 'Upper@Example.com')"), /check constraint/);
    await db.query("INSERT INTO users (name, email) VALUES ('A', 'same@example.com')");
    await assert.rejects(db.query("INSERT INTO users (name, email) VALUES ('B', 'same@example.com')"), /duplicate key/);
  });

  it("refuses negative stock and reservations above stock", async function () {
    await assert.rejects(db.query("UPDATE inventory SET on_hand = -1 WHERE variant_id = $1", [variants["GUD-1KG"]]), /check constraint/);
    await assert.rejects(db.query("UPDATE inventory SET reserved = on_hand + 1 WHERE variant_id = $1", [variants["GUD-1KG"]]), /check constraint/);
  });

  it("refuses inconsistent order totals and invalid statuses", async function () {
    const base = `INSERT INTO orders (order_number, channel, status, payment_method, payment_status, stock_state, customer_name, email, phone,
                  shipping_address, billing_address, subtotal_paise, shipping_paise, total_paise)
                  VALUES ($1, 'retail', $2, 'razorpay', 'pending', 'none', 'N', 'e@example.com', '9999999999', '{}', '{}', 100, 10, $3)`;
    await assert.rejects(db.query(base, ["T1", "pending_payment", 999]), /check constraint/);
    await assert.rejects(db.query(base, ["T2", "teleported", 110]), /check constraint/);
    await db.query(base, ["T3", "pending_payment", 110]);
  });

  it("allows bank transfer only for wholesale orders", async function () {
    await assert.rejects(db.query(
      `INSERT INTO orders (order_number, channel, status, payment_method, payment_status, stock_state, customer_name, email, phone,
       shipping_address, billing_address, subtotal_paise, total_paise)
       VALUES ('T4', 'retail', 'pending_payment', 'bank_transfer', 'pending', 'none', 'N', 'e@example.com', '9', '{}', '{}', 100, 100)`
    ), /check constraint/);
  });

  it("rejects PIN codes that cannot exist", async function () {
    const user = await db.one("INSERT INTO users (name, email) VALUES ('P', 'pin@example.com') RETURNING id");
    await assert.rejects(db.query(
      "INSERT INTO addresses (user_id, name, phone, line1, city, state, postal_code) VALUES ($1, 'P', '9', 'l', 'c', 's', '012345')", [user.id]
    ), /check constraint/);
  });
});

describe("inventory service", function () {
  async function stock(sku) {
    return db.one("SELECT on_hand, reserved FROM inventory WHERE variant_id = $1", [variants[sku]]);
  }

  it("reserves, commits, releases and restocks with an audit trail", async function () {
    const lines = [{ variantId: variants["KHAND-1KG"], quantity: 3 }];
    await db.transaction(function (tx) { return inventory.reserve(tx, lines, { note: "t" }); });
    assert.deepEqual(await stock("KHAND-1KG"), { on_hand: 10, reserved: 3 });
    await db.transaction(function (tx) { return inventory.commitReserved(tx, lines, {}); });
    assert.deepEqual(await stock("KHAND-1KG"), { on_hand: 7, reserved: 0 });
    await db.transaction(function (tx) { return inventory.restock(tx, lines, "return", {}); });
    assert.deepEqual(await stock("KHAND-1KG"), { on_hand: 10, reserved: 0 });
    await db.transaction(function (tx) { return inventory.reserve(tx, lines, {}); });
    await db.transaction(function (tx) { return inventory.release(tx, lines, {}); });
    assert.deepEqual(await stock("KHAND-1KG"), { on_hand: 10, reserved: 0 });
    const moves = await db.many("SELECT reason, on_hand_change, reserved_change FROM inventory_movements WHERE variant_id = $1 ORDER BY id", [variants["KHAND-1KG"]]);
    assert.deepEqual(moves.map(function (m) { return m.reason; }), ["reserve", "commit", "return", "reserve", "release"]);
  });

  it("rolls back every line when one line is out of stock", async function () {
    const lines = [{ variantId: variants["GUD-1KG"], quantity: 2 }, { variantId: variants["SHAKAR-1KG"], quantity: 50 }];
    await assert.rejects(db.transaction(function (tx) { return inventory.reserve(tx, lines, {}); }), function (error) {
      return error.code === "OUT_OF_STOCK" && error.status === 409;
    });
    assert.deepEqual(await stock("GUD-1KG"), { on_hand: 10, reserved: 0 });
  });

  it("does not let an adjustment take stock below what is reserved", async function () {
    await db.transaction(function (tx) { return inventory.reserve(tx, [{ variantId: variants["SHAKAR-1KG"], quantity: 4 }], {}); });
    await assert.rejects(db.transaction(function (tx) { return inventory.adjust(tx, variants["SHAKAR-1KG"], -7, {}); }), /below the 4 units reserved/);
    const after = await db.transaction(function (tx) { return inventory.adjust(tx, variants["SHAKAR-1KG"], -6, { note: "damaged" }); });
    assert.deepEqual(after, { on_hand: 4, reserved: 4 });
  });
});
