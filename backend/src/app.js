"use strict";
const express = require("express");
const { createAuth } = require("./auth");
const { listProducts } = require("./catalog");
const { createRazorpayGateway } = require("./payments/razorpay");
const { authRoutes } = require("./routes/auth");
const { accountRoutes } = require("./routes/account");
const { postalRoutes } = require("./routes/postal");
const { wholesaleRoutes } = require("./routes/wholesale");
const { orderRoutes } = require("./routes/orders");

function passThrough(_request, _response, next) { next(); }

// Builds the Express application. `db` must already be initialized.
function createApp(deps) {
  const config = deps.config;
  const db = deps.db;
  const auth = deps.auth || createAuth(db, config);
  const limits = deps.limits || {
    login: passThrough, signup: passThrough, wholesale: passThrough, postalLookup: passThrough, checkout: passThrough,
  };
  const routeDeps = {
    db: db,
    config: config,
    auth: auth,
    limits: limits,
    razorpay: deps.razorpay !== undefined ? deps.razorpay : createRazorpayGateway(config.razorpay),
  };

  const app = express();
  app.use(express.json({ limit: "16kb" }));

  app.use("/api/auth", authRoutes(routeDeps));
  app.use("/api/account", accountRoutes(routeDeps));
  app.get("/api/products", function (_request, response) {
    response.json({ products: listProducts() });
  });
  app.use("/api/postal-codes", postalRoutes(routeDeps));
  app.use("/api/wholesale", wholesaleRoutes(routeDeps));
  app.use("/api/orders", orderRoutes(routeDeps));

  app.use(express.static(config.frontendDirectory));
  return app;
}

module.exports = { createApp };
