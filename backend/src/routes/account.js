"use strict";
const express = require("express");
const { requireAuth } = require("../auth");
const { RequestError, asyncRoute } = require("../errors");
const addresses = require("../services/addresses");
const { customerOrderView, orderAccessToken } = require("../services/orders");
const quotations = require("../services/quotations");
const { validateAddress } = require("../validation");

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

  router.get("/quotes", asyncRoute(async function (request, response) {
    response.json({ quotes: await quotations.listForCustomer(db, request.user), emailVerified: Boolean(request.user.email_verified_at) });
  }, "Could not load quotations", "Could not load your quotations."));

  router.post("/quotes/:quoteNumber/accept", asyncRoute(async function (request, response) {
    const body = request.body || {};
    const deliveryAddress = validateAddress(body.deliveryAddress);
    const billingAddress = body.billingAddress ? validateAddress(body.billingAddress) : deliveryAddress;
    const result = await quotations.acceptQuote(deps, request.user, String(request.params.quoteNumber).slice(0, 20), {
      paymentMethod: body.paymentMethod, deliveryAddress: deliveryAddress, billingAddress: billingAddress,
    });
    const payload = {
      orderNumber: result.order.order_number,
      accessToken: orderAccessToken(deps.config.appSecret, result.order.order_number),
      paymentMethod: result.order.payment_method,
      amount: result.order.total_paise,
      currency: "INR",
    };
    if (result.razorpayOrderId) {
      payload.keyId = deps.razorpay.keyId;
      payload.orderId = result.razorpayOrderId;
    }
    if (result.razorpayError) payload.paymentError = "Online payment could not be started. Please try again from your order page.";
    response.status(201).json(payload);
  }, "Could not accept quotation", "Could not accept the quotation. Please try again."));

  router.post("/quotes/:quoteNumber/reject", asyncRoute(async function (request, response) {
    await quotations.rejectQuote(db, request.user, String(request.params.quoteNumber).slice(0, 20));
    response.json({ success: true });
  }, "Could not decline quotation", "Could not decline the quotation."));

  return router;
}

module.exports = { accountRoutes };
