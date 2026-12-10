"use strict";
// Starts an embedded PostgreSQL and the real app in-process for browser tests,
// and returns a teardown that stops both (no orphaned processes on Windows).
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");

const E2E_PORT = 4173;
const RAZORPAY_SECRET = "e2e_test_secret_not_real";

function freePort() {
  return new Promise(function (resolve, reject) {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", function () { const p = s.address().port; s.close(function () { resolve(p); }); });
  });
}

module.exports = async function globalSetup() {
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const { loadConfig } = require("../src/config");
  const { createDatabase } = require("../src/db/pool");
  const { migrate } = require("../src/db/migrate");
  const { seedDemoCatalog } = require("../src/db/demo-catalog");
  const { createApp, createServices } = require("../src/app");
  const { createFakeRazorpay, silentLogger } = require("../test/helpers");

  const pgPort = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "upmithas-e2e-pg-"));
  const pg = new EmbeddedPostgres({ databaseDir: dataDir, port: pgPort, user: "postgres", password: "postgres", persistent: false, onLog: function () {}, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("upmithas_e2e");
  const databaseUrl = "postgres://postgres:postgres@127.0.0.1:" + pgPort + "/upmithas_e2e";

  const config = loadConfig({
    NODE_ENV: "test", DATABASE_URL: databaseUrl, PORT: String(E2E_PORT), PUBLIC_BASE_URL: "http://127.0.0.1:" + E2E_PORT,
    APP_SECRET: "e2e-app-secret-e2e-app-secret-0123456789", RATE_LIMIT_MULTIPLIER: "50", RAZORPAY_WEBHOOK_SECRET: "e2e_webhook_secret",
    SHIPPING_MOCK_UNSERVICEABLE: "744301", SHIPPING_MOCK_NO_COD: "110001",
  });
  const db = createDatabase({ connectionString: databaseUrl });
  await migrate(db);
  await seedDemoCatalog(db, { stock: 100 });
  const razorpay = createFakeRazorpay(RAZORPAY_SECRET);
  const logged = [];
  const logger = Object.assign({}, silentLogger, {
    error: function (obj, msg) { logged.push(msg); console.error("[app error]", msg, obj && obj.err ? obj.err.message : ""); },
  });
  logger.child = function () { return logger; };
  const services = createServices({ config: config, db: db, logger: logger, razorpay: razorpay });
  await services.settings.update("checkout", { codEnabled: true, codFeePaise: 3000, shippingFeePaise: 5000, freeShippingThresholdPaise: 50000, codMaxOrderPaise: 300000 });
  await services.settings.update("bankTransfer", { accountName: "E2E Test Account", accountNumber: "000111222333", ifsc: "TEST0000001", bankName: "Test Bank" });
  await services.settings.update("business", { supportEmail: "help@example.test" });
  const app = createApp(services);
  const server = await new Promise(function (resolve) { const s = app.listen(E2E_PORT, "127.0.0.1", function () { resolve(s); }); });

  process.env.E2E_DATABASE_URL = databaseUrl;
  process.env.E2E_RAZORPAY_SECRET = RAZORPAY_SECRET;

  return async function teardown() {
    await new Promise(function (resolve) { server.close(resolve); server.closeAllConnections(); });
    await db.close();
    await pg.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
};
