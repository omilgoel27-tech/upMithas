"use strict";
const crypto = require("node:crypto");
const { Client } = require("pg");
const { createDatabase } = require("../../src/db/pool");
const { migrate } = require("../../src/db/migrate");

function adminUrl() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set. Run the tests with `npm test`.");
  return url;
}

async function adminQuery(sql) {
  const client = new Client({ connectionString: adminUrl() });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

// Creates an empty, migrated database for one test file.
async function createTestDatabase() {
  const name = "upm_test_" + process.pid + "_" + crypto.randomBytes(4).toString("hex");
  await adminQuery("CREATE DATABASE \"" + name + "\" ENCODING 'UTF8' TEMPLATE template0");
  const url = new URL(adminUrl());
  url.pathname = "/" + name;
  const db = createDatabase({ connectionString: url.toString(), maxConnections: 10 });
  await migrate(db);
  return {
    db: db,
    url: url.toString(),
    async drop() {
      await db.close();
      await adminQuery('DROP DATABASE IF EXISTS "' + name + '" WITH (FORCE)');
    },
  };
}

module.exports = { createTestDatabase };
