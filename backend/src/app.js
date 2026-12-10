"use strict";
const express = require("express");
const { createAuth } = require("./auth");
const { listProducts } = require("./catalog");
const { createRazorpayGateway } = require("./payments/razorpay");
const { securityHeaders, createRateLimits } = require("./security");
const { authRoutes } = require("./routes/auth");
const { accountRoutes } = require("./routes/account");
const { postalRoutes } = require("./routes/postal");
const { wholesaleRoutes } = require("./routes/wholesale");
const { orderRoutes } = require("./routes/orders");

// Converts errors that escape route handlers (for example malformed JSON) into
// JSON responses without exposing stack traces.
function apiErrorHandler(error, _request, response, next) {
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
  console.error("Unhandled request error:", error.message);
  response.status(500).json({ error: "Something went wrong. Please try again." });
}

// Builds the Express application. `db` must already be initialized.
function createApp(deps) {
  const config = deps.config;
  const db = deps.db;
  const auth = deps.auth || createAuth(db, config);
  const routeDeps = {
    db: db,
    config: config,
    auth: auth,
    limits: deps.limits || createRateLimits(config),
    verifyGoogleCredential: deps.verifyGoogleCredential,
    razorpay: deps.razorpay !== undefined ? deps.razorpay : createRazorpayGateway(config.razorpay),
  };

  const app = express();
  app.set("trust proxy", config.trustProxy);
  app.use(securityHeaders(config));
  app.use(express.json({ limit: "16kb" }));

  app.use("/api/auth", authRoutes(routeDeps));
  app.use("/api/account", accountRoutes(routeDeps));
  app.get("/api/products", function (_request, response) {
    response.json({ products: listProducts() });
  });
  app.use("/api/postal-codes", postalRoutes(routeDeps));
  app.use("/api/wholesale", wholesaleRoutes(routeDeps));
  app.use("/api/orders", orderRoutes(routeDeps));
  app.use("/api", function (_request, response) {
    response.status(404).json({ error: "Not found." });
  });
  app.use("/api", apiErrorHandler);

  app.use(express.static(config.frontendDirectory));
  return app;
}

module.exports = { createApp };
