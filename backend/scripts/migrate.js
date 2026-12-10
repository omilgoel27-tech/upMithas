"use strict";
// Applies pending database migrations. Usage: npm run migrate
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const { loadConfig } = require("../src/config");
const { createDatabase } = require("../src/db/pool");
const { migrate } = require("../src/db/migrate");

(async function () {
  const config = loadConfig();
  const db = createDatabase({ connectionString: config.databaseUrl, ssl: config.databaseSsl });
  try {
    const applied = await migrate(db);
    console.log(applied.length ? "Applied: " + applied.join(", ") : "Database is up to date.");
  } finally {
    await db.close();
  }
})().catch(function (error) {
  console.error(error.message);
  process.exitCode = 1;
});
