"use strict";
const express = require("express");
const { requireAuth } = require("../auth");
const { RequestError, asyncRoute } = require("../errors");
const addresses = require("../services/addresses");
const { customerOrderView } = require("../services/orders");

function idParam(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new RequestError("Not found.", 404);
  return id;
}

function accountRoutes(deps) {
  const db = deps.db;
  const router = express.Router();
  router.use(deps.auth.authenticate);
  router.use(function (request, response, next) {
    if (requireAuth(request, response)) next();
  });

  router.get("/orders", asyncRoute(async function (request, response) {
    const rows = await db.many("SELECT * FROM orders WHERE user_id = $1 ORDER BY id DESC LIMIT 100", [request.user.id]);
    const orders = [];
    for (const row of rows) {
      const view = await customerOrderView(db, row);
      // orderId kept for older account pages.
      orders.push(Object.assign(view, { orderId: view.orderNumber }));
    }
    response.json({ orders: orders });
  }, "Could not load customer orders", "Could not load your orders. Please try again."));

  router.get("/addresses", asyncRoute(async function (request, response) {
    response.json({ addresses: await addresses.list(db, request.user.id) });
  }, "Could not load addresses", "Could not load your addresses."));

  router.post("/addresses", asyncRoute(async function (request, response) {
    const address = addresses.validateSavedAddress(request.body);
    const saved = await db.transaction(function (tx) { return addresses.create(tx, request.user.id, address); });
    response.status(201).json({ address: saved });
  }, "Could not save address", "Could not save the address."));

  router.put("/addresses/:id", asyncRoute(async function (request, response) {
    const address = addresses.validateSavedAddress(request.body);
    const saved = await db.transaction(function (tx) { return addresses.update(tx, request.user.id, idParam(request.params.id), address); });
    response.json({ address: saved });
  }, "Could not update address", "Could not save the address."));

  router.delete("/addresses/:id", asyncRoute(async function (request, response) {
    await db.transaction(function (tx) { return addresses.remove(tx, request.user.id, idParam(request.params.id)); });
    response.json({ success: true });
  }, "Could not delete address", "Could not delete the address."));

  return router;
}

module.exports = { accountRoutes };
