"use strict";
const express = require("express");
const { asyncRoute } = require("../errors");
const catalog = require("../services/catalog");

function catalogRoutes(deps) {
  const router = express.Router();

  router.get("/products", asyncRoute(async function (request, response) {
    const category = typeof request.query.category === "string" ? request.query.category.slice(0, 60) : "";
    const search = typeof request.query.q === "string" ? request.query.q.trim().slice(0, 60) : "";
    response.set("Cache-Control", "no-cache");
    response.json({ products: await catalog.listProducts(deps.db, { category: category, search: search }) });
  }, "Could not load products", "Could not load products. Please try again."));

  router.get("/categories", asyncRoute(async function (_request, response) {
    response.json({ categories: await catalog.listCategories(deps.db) });
  }, "Could not load categories", "Could not load categories. Please try again."));

  // Public business details and policies for the footer and policy pages.
  router.get("/site-info", asyncRoute(async function (_request, response) {
    const business = await deps.settings.get("business");
    const policies = await deps.settings.get("policies");
    response.set("Cache-Control", "public, max-age=300");
    response.json({ business: business, policies: policies });
  }));

  return router;
}

module.exports = { catalogRoutes };
