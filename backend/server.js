"use strict";
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const { loadConfig } = require("./src/config");
const { openDatabase, initializeDatabase } = require("./src/db");
const { createAuth } = require("./src/auth");
const { createApp } = require("./src/app");

async function main() {
  const config = loadConfig();
  const db = openDatabase(config.databasePath);
  try {
    await initializeDatabase(db);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    await db.close();
    return;
  }

  const auth = createAuth(db, config);
  const app = createApp({ config: config, db: db, auth: auth });
  function deleteExpiredSessions() {
    auth.deleteExpiredSessions().catch(function (error) {
      console.error("Could not delete expired sessions:", error.message);
    });
  }
  deleteExpiredSessions();
  setInterval(deleteExpiredSessions, 60 * 60 * 1000).unref();
  app.listen(config.port, function () {
    console.log("UP Mithas is available at http://localhost:" + config.port);
  });
}

main();
