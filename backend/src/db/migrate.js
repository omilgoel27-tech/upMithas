"use strict";
const fs = require("node:fs");
const path = require("node:path");

const migrationsDirectory = path.join(__dirname, "..", "..", "migrations");

// Applies migrations/NNNN_name.sql files in order, each in its own transaction,
// recording them in schema_migrations. A lock stops two processes migrating at
// once. Applied migrations must never be edited; add a new file instead.
async function migrate(db, options) {
  const directory = (options && options.directory) || migrationsDirectory;
  const files = fs.readdirSync(directory).filter(function (file) { return /^\d{4}_[a-z0-9_]+\.sql$/.test(file); }).sort();
  const applied = [];
  const encoding = await db.one("SHOW server_encoding");
  if (encoding.server_encoding !== "UTF8") {
    throw new Error("The database must use UTF8 encoding (found " + encoding.server_encoding + "). Create it with ENCODING 'UTF8'.");
  }
  await db.transaction(async function (tx) {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('upmithas_migrations'))");
    await tx.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const done = new Set((await tx.many("SELECT version FROM schema_migrations")).map(function (row) { return row.version; }));
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = fs.readFileSync(path.join(directory, file), "utf8");
      try {
        await tx.query(sql);
      } catch (error) {
        error.message = "Migration " + file + " failed: " + error.message;
        throw error;
      }
      await tx.query("INSERT INTO schema_migrations (version) VALUES ($1)", [file]);
      applied.push(file);
    }
  });
  return applied;
}

module.exports = { migrate };
