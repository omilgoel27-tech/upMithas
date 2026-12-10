"use strict";
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, ".env"), quiet: true });

const { loadConfig } = require("./src/config");
const { createLogger } = require("./src/logger");
const { createDatabase } = require("./src/db/pool");
const { migrate } = require("./src/db/migrate");
const { createApp, createServices } = require("./src/app");
const { startJobs } = require("./src/jobs");

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  const logger = createLogger(config);
  const db = createDatabase({ connectionString: config.databaseUrl, ssl: config.databaseSsl, logger: logger });

  try {
    const applied = await migrate(db);
    if (applied.length) logger.info({ migrations: applied }, "Applied database migrations");
  } catch (error) {
    logger.fatal({ err: error }, "Could not prepare the database");
    await db.close();
    process.exitCode = 1;
    return;
  }

  const services = createServices({ config: config, db: db, logger: logger });
  const app = createApp(services);
  const server = app.listen(config.port, function () {
    logger.info({ port: config.port, shipping: config.shipping.provider, email: config.email.transport }, "UP Mithas is available at http://localhost:" + config.port);
  });
  const stopJobs = config.jobsEnabled ? startJobs(services) : async function () {};

  // Graceful shutdown: stop accepting requests, let in-flight requests and
  // jobs finish, then close the database pool.
  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal: signal }, "Shutting down");
    const force = setTimeout(function () {
      logger.error("Forced shutdown after timeout");
      process.exit(1);
    }, 25000);
    force.unref();
    await new Promise(function (resolve) { server.close(resolve); server.closeIdleConnections(); });
    await stopJobs();
    await db.close();
    logger.info("Shutdown complete");
  }
  process.on("SIGTERM", function () { shutdown("SIGTERM"); });
  process.on("SIGINT", function () { shutdown("SIGINT"); });
}

main();
