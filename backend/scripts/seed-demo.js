"use strict";
// Loads the demo catalogue (3 products, demo stock) into a DEVELOPMENT database.
// Refuses to run when NODE_ENV=production.
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const { loadConfig } = require("../src/config");
const { createDatabase } = require("../src/db/pool");
const { migrate } = require("../src/db/migrate");
const { seedDemoCatalog } = require("../src/db/demo-catalog");

(async function () {
  const config = loadConfig();
  if (config.isProduction) throw new Error("Refusing to load demo data with NODE_ENV=production.");
  const db = createDatabase({ connectionString: config.databaseUrl, ssl: config.databaseSsl });
  try {
    await migrate(db);
    const variants = await seedDemoCatalog(db);
    console.log("Demo catalogue loaded:", Object.keys(variants).join(", "));
  } finally {
    await db.close();
  }
})().catch(function (error) {
  console.error(error.message);
  process.exitCode = 1;
});
