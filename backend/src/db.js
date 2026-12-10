"use strict";
const fs = require("node:fs");
const path = require("node:path");
const sqlite3 = require("sqlite3");

const schema = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_salt TEXT,
    password_hash TEXT,
    google_sub TEXT UNIQUE,
    phone TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    city TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT '',
    postal_code TEXT NOT NULL DEFAULT '',
    email_verified_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS wholesale_leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    company TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    requirement TEXT NOT NULL,
    message TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS checkout_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    razorpay_order_id TEXT NOT NULL UNIQUE,
    user_id INTEGER REFERENCES users(id),
    amount_paise INTEGER NOT NULL,
    currency TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('created', 'paid')),
    items TEXT NOT NULL,
    delivery_address TEXT NOT NULL,
    billing_address TEXT NOT NULL,
    payment_id TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    paid_at TEXT
  );
`;

// Promise wrapper around a SQLite connection.
function openDatabase(databasePath) {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new sqlite3.Database(databasePath);

  function run(sql, params) {
    return new Promise(function (resolve, reject) {
      db.run(sql, params || [], function (error) {
        if (error) reject(error);
        else resolve({ lastID: this.lastID, changes: this.changes });
      });
    });
  }

  function get(sql, params) {
    return new Promise(function (resolve, reject) {
      db.get(sql, params || [], function (error, row) {
        if (error) reject(error);
        else resolve(row);
      });
    });
  }

  function all(sql, params) {
    return new Promise(function (resolve, reject) {
      db.all(sql, params || [], function (error, rows) {
        if (error) reject(error);
        else resolve(rows);
      });
    });
  }

  function exec(sql) {
    return new Promise(function (resolve, reject) {
      db.exec(sql, function (error) {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  function close() {
    return new Promise(function (resolve) {
      db.close(function () { resolve(); });
    });
  }

  return { run, get, all, exec, close };
}

// Creates tables and applies in-place migrations. Each step reports which
// stage failed, matching the original startup messages.
async function initializeDatabase(db) {
  async function step(message, action) {
    try {
      return await action();
    } catch (error) {
      error.message = message + " " + error.message;
      throw error;
    }
  }

  // SQLite ignores REFERENCES / ON DELETE CASCADE unless this is switched on.
  // It is a per-connection setting; node-sqlite3 keeps one connection per
  // Database object, so setting it once here covers every later query. It runs
  // before anything else, and startup fails if it did not take effect.
  await step("Could not enable foreign-key enforcement:", async function () {
    await db.run("PRAGMA foreign_keys = ON");
    const setting = await db.get("PRAGMA foreign_keys");
    if (!setting || setting.foreign_keys !== 1) {
      throw new Error("PRAGMA foreign_keys is still off.");
    }
  });
  await step("Could not initialize the application database:", function () {
    return db.exec(schema);
  });
  const columns = await step("Could not inspect the checkout database:", function () {
    return db.all("PRAGMA table_info(checkout_orders)");
  });
  const hasUserId = columns.some(function (column) { return column.name === "user_id"; });
  if (!hasUserId) {
    await step("Could not add customer account support to the checkout database:", function () {
      return db.run("ALTER TABLE checkout_orders ADD COLUMN user_id INTEGER REFERENCES users(id)");
    });
  }
  const userColumns = await step("Could not inspect the users table:", function () {
    return db.all("PRAGMA table_info(users)");
  });
  if (!userColumns.some(function (column) { return column.name === "email_verified_at"; })) {
    await step("Could not add email verification support:", function () {
      return db.run("ALTER TABLE users ADD COLUMN email_verified_at TEXT");
    });
  }
  await step("Could not index customer orders:", function () {
    return db.run("CREATE INDEX IF NOT EXISTS checkout_orders_user_id ON checkout_orders(user_id)");
  });
}

module.exports = { openDatabase, initializeDatabase };
