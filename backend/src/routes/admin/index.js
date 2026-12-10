"use strict";
const express = require("express");
const { requireRole } = require("../../auth");
const { adminCatalogRoutes } = require("./catalog");
const { adminOrderRoutes } = require("./orders");
const { adminOtherRoutes } = require("./other");

// Admin API. Every route requires a signed-in staff or admin account; routes
// touching money, prices, stock levels, settings or roles require admin.
function adminRoutes(deps) {
  const router = express.Router();
  router.use(deps.limits.admin, deps.auth.authenticate, requireRole(["staff"]));
  router.use(function (_request, response, next) {
    response.set("Cache-Control", "no-store");
    next();
  });
  router.use(adminCatalogRoutes(deps));
  router.use(adminOrderRoutes(deps));
  router.use(adminOtherRoutes(deps));
  return router;
}

module.exports = { adminRoutes };
