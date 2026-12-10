"use strict";
const crypto = require("node:crypto");
const express = require("express");
const { createAuth } = require("./auth");
const { createRazorpayGateway } = require("./payments/razorpay");
const { securityHeaders, createRateLimits, originGuard } = require("./security");
const { createSettings } = require("./services/settings");
const { createNotifier } = require("./services/notifications");
const addresses = require("./services/addresses");
const { createShippingProvider } = require("./services/shipping");
const shipments = require("./services/shipments");
const { authRoutes } = require("./routes/auth");
const { accountRoutes } = require("./routes/account");
const { catalogRoutes } = require("./routes/catalog");
const { postalRoutes } = require("./routes/postal");
const { wholesaleRoutes } = require("./routes/wholesale");
const { orderRoutes } = require("./routes/orders");
const { webhookRoutes } = require("./routes/webhooks");
const { adminRoutes } = require("./routes/admin");
const { refundWebhookHandlers } = require("./services/fulfilment");

// Converts errors that escape route handlers (for example malformed JSON) into
// JSON responses without exposing stack traces.
function apiErrorHandler(error, request, response, next) {
  if (response.headersSent) return next(error);
  if (error.type === "entity.parse.failed") {
    return response.status(400).json({ error: "The request body is not valid JSON." });
  }
  if (error.type === "entity.too.large") {
    return response.status(413).json({ error: "The request is too large." });
  }
  if (error.status >= 400 && error.status < 500) {
    return response.status(error.status).json({ error: "The request could not be processed." });
  }
  (request.log || console).error({ err: error }, "Unhandled request error");
  response.status(500).json({ error: "Something went wrong. Please try again." });
}

// Logs one line per API request (no bodies, cookies or query strings).
function requestLogger(logger) {
  return function (request, response, next) {
    const started = process.hrtime.bigint();
    const requestId = crypto.randomUUID();
    request.log = logger.child({ requestId: requestId });
    response.set("X-Request-Id", requestId);
    response.on("finish", function () {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const level = response.statusCode >= 500 ? "error" : response.statusCode >= 400 ? "warn" : "info";
      request.log[level]({ method: request.method, path: request.baseUrl + request.path, status: response.statusCode, ms: Math.round(ms) }, "request");
    });
    next();
  };
}

// Builds every shared service from configuration; tests may override any of them.
function createServices(deps) {
  const config = deps.config;
  const services = Object.assign({}, deps);
  services.settings = deps.settings || createSettings(deps.db);
  services.auth = deps.auth || createAuth(deps.db, config);
  services.limits = deps.limits || createRateLimits(config);
  services.razorpay = deps.razorpay !== undefined ? deps.razorpay : createRazorpayGateway(config.razorpay);
  services.addresses = addresses;
  services.shipping = deps.shipping || createShippingProvider(config, services.settings);
  services.notify = deps.notify || createNotifier(services);
  services.webhookHandlers = Object.assign(refundWebhookHandlers(services), deps.webhookHandlers || {});
  return services;
}

// Builds the Express application. The database must already be migrated.
function createApp(deps) {
  const services = deps.settings && deps.notify && deps.auth ? deps : createServices(deps);
  const config = services.config;
  const logger = services.logger;

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);
  app.use(securityHeaders(config));

  // Health checks for the hosting platform: liveness and database readiness.
  app.get("/healthz", function (_request, response) {
    response.json({ status: "ok" });
  });
  app.get("/readyz", async function (_request, response) {
    try {
      await services.db.ping();
      response.json({ status: "ok" });
    } catch (_error) {
      response.status(503).json({ status: "unavailable" });
    }
  });

  if (logger) app.use("/api", requestLogger(logger));
  // Webhooks need the raw body for signature checks, so they come before the
  // JSON parser, and they are server-to-server (no Origin check).
  app.use("/api/webhooks", webhookRoutes(services));
  app.post("/api/webhooks/shipping", express.json({ limit: "256kb" }), async function (request, response) {
    let update;
    try {
      update = services.shipping.parseWebhook(request);
    } catch (error) {
      return response.status(error.status || 400).json({ error: "Rejected." });
    }
    if (!update) return response.json({ status: "ignored" });
    try {
      const shipment = await services.db.one("SELECT * FROM shipments WHERE awb = $1", [update.awb]);
      if (!shipment) return response.json({ status: "unknown_awb" });
      const outcome = await shipments.applyTrackingUpdate(services, shipment, update);
      response.json({ status: "processed", changed: outcome.changed });
    } catch (error) {
      // Shiprocket expects only 200 responses; the tracking poll job picks up
      // anything that failed here.
      (request.log || console).error({ err: error }, "Shipping webhook failed");
      response.json({ status: "error" });
    }
  });
  app.use("/api", originGuard(config));
  app.use(express.json({ limit: "32kb" }));

  app.use("/api/auth", authRoutes(services));
  app.use("/api/account", accountRoutes(services));
  app.use("/api", catalogRoutes(services));
  app.use("/api/postal-codes", postalRoutes(services));
  app.use("/api/wholesale", wholesaleRoutes(services));
  app.use("/api/orders", orderRoutes(services));
  app.use("/api/admin", adminRoutes(services));
  if (services.extraRoutes) services.extraRoutes(app, services);
  app.use("/api", function (_request, response) {
    response.status(404).json({ error: "Not found." });
  });
  app.use("/api", apiErrorHandler);

  // Images rarely change: cache them for a week. Pages, scripts and styles
  // are revalidated on every visit so a new deploy shows up immediately.
  app.use(express.static(config.frontendDirectory, {
    extensions: ["html"],
    setHeaders: function (response, filePath) {
      if (/.(png|jpe?g|webp|gif|svg|ico)$/i.test(filePath)) response.set("Cache-Control", "public, max-age=604800");
      else response.set("Cache-Control", "no-cache");
    },
  }));
  return app;
}

module.exports = { createApp, createServices };
