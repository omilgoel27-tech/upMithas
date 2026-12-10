"use strict";
const { Pool, types } = require("pg");

// bigint columns (ids, paise) come back as strings by default. All values we
// store fit safely in a JS number (paise totals are far below 2^53).
types.setTypeParser(20, function (value) { return value === null ? null : Number(value); });

// Creates a database handle with query helpers and transactions.
function createDatabase(options) {
  const pool = new Pool({
    connectionString: options.connectionString,
    max: options.maxConnections || 10,
    ssl: options.ssl || undefined,
    application_name: "upmithas",
  });
  pool.on("error", function (error) {
    // An idle client failed (e.g. the server restarted). The pool replaces it.
    if (options.logger) options.logger.error({ err: error }, "PostgreSQL idle client error");
  });

  function wrap(executor) {
    return {
      query: function (sql, params) { return executor.query(sql, params); },
      async one(sql, params) {
        const result = await executor.query(sql, params);
        return result.rows[0];
      },
      async many(sql, params) {
        const result = await executor.query(sql, params);
        return result.rows;
      },
    };
  }

  const db = wrap(pool);

  // Runs fn(tx) inside a transaction; commits on success, rolls back on error.
  db.transaction = async function (fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(wrap(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(function () {});
      throw error;
    } finally {
      client.release();
    }
  };

  // Runs fn only if this process obtains the named lock, so periodic jobs do
  // not run twice when several app instances share one database.
  db.withAdvisoryLock = async function (name, fn) {
    const client = await pool.connect();
    try {
      const locked = (await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS ok", [name])).rows[0].ok;
      if (!locked) return { skipped: true };
      try {
        return { skipped: false, result: await fn() };
      } finally {
        await client.query("SELECT pg_advisory_unlock(hashtext($1))", [name]);
      }
    } finally {
      client.release();
    }
  };

  db.ping = async function () {
    await pool.query("SELECT 1");
  };
  db.close = function () { return pool.end(); };
  db.pool = pool;
  return db;
}

module.exports = { createDatabase };
