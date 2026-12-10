"use strict";
const express = require("express");
const { RequestError, asyncRoute } = require("../errors");
const { requireObject, validateAddress, optionalText, postalCodePattern } = require("../validation");
const { validPaymentSignature } = require("../payments/razorpay");
const orders = require("../services/orders");
const fulfilment = require("../services/fulfilment");

function orderRoutes(deps) {
  const db = deps.db;
  const router = express.Router();

  // Prices a cart for the checkout page: totals, shipping and payment options.
  router.post("/quote", deps.limits.checkout, asyncRoute(async function (request, response) {
    const body = requireObject(request.body, "Invalid checkout details.");
    const postalCode = optionalText(body.postalCode);
    let serviceability = null;
    if (postalCode && postalCodePattern.test(postalCode) && deps.shipping) {
      serviceability = await deps.shipping.checkServiceability({ deliveryPostalCode: postalCode, cod: true });
    }
    const quote = await orders.quoteCheckout(db, deps.settings, body.items, {
      codServiceable: serviceability ? serviceability.codAvailable : undefined,
    });
    response.json({
      currency: "INR",
      items: quote.lines.map(function (line) {
        return { sku: line.sku, name: line.productName, size: line.variantLabel, qty: line.quantity, unitPrice: line.unitPricePaise, lineTotal: line.lineTotalPaise };
      }),
      subtotal: quote.subtotalPaise,
      shipping: quote.shippingPaise,
      tax: quote.taxPaise,
      pricesIncludeGst: quote.pricesIncludeGst,
      total: quote.subtotalPaise + quote.shippingPaise,
      onlinePaymentAvailable: Boolean(deps.razorpay),
      cod: { available: quote.codAvailable, fee: quote.codFeePaise, reason: quote.codUnavailableReason },
      delivery: serviceability
        ? { checked: true, serviceable: serviceability.serviceable, estimatedDays: serviceability.estimatedDays || null }
        : { checked: false },
    });
  }, "Could not price checkout", "Could not calculate your order total. Please try again."));

  router.post("/create", deps.limits.checkout, deps.auth.authenticate, asyncRoute(async function (request, response) {
    const body = requireObject(request.body, "Invalid checkout details.");
    // Validate everything before contacting any provider.
    const deliveryAddress = validateAddress(body.deliveryAddress);
    const billingAddress = validateAddress(body.billingAddress);
    const paymentMethod = body.paymentMethod === undefined ? "razorpay" : body.paymentMethod;
    if (!Array.isArray(body.items) || body.items.length === 0) throw new RequestError("Your cart is empty or invalid.");
    const result = await orders.createRetailOrder(deps, {
      user: request.user,
      items: body.items,
      deliveryAddress: deliveryAddress,
      billingAddress: billingAddress,
      paymentMethod: paymentMethod,
      customerNote: optionalText(body.note).slice(0, 500),
    });
    const order = result.order;
    const payload = {
      orderNumber: order.order_number,
      accessToken: orders.orderAccessToken(deps.config.appSecret, order.order_number),
      status: order.status,
      paymentMethod: order.payment_method,
      amount: order.total_paise,
      currency: "INR",
    };
    if (result.razorpayOrderId) {
      payload.keyId = deps.razorpay.keyId;
      payload.orderId = result.razorpayOrderId;
    }
    response.status(201).json(payload);
  }, "Could not create checkout order", "Could not place your order. Please try again.", 502));

  // Called by the browser after Razorpay Checkout succeeds. The signature
  // proves the payment came from Razorpay for this Razorpay order.
  router.post("/verify", asyncRoute(async function (request, response) {
    if (!deps.razorpay) return response.status(503).json({ error: "Online payment is not configured yet." });
    const body = request.body;
    const orderId = body && body.orderId;
    const paymentId = body && body.paymentId;
    if (typeof orderId !== "string" || typeof paymentId !== "string" || !paymentId || orderId.length > 64 || paymentId.length > 64) {
      throw new RequestError("Payment verification details are incomplete.");
    }
    if (!validPaymentSignature(deps.razorpay.keySecret, orderId, paymentId, body.signature)) {
      return response.status(400).json({ error: "Payment verification failed." });
    }
    const outcome = await orders.recordRazorpayCapture(deps, {
      razorpayOrderId: orderId, razorpayPaymentId: paymentId, source: "checkout",
    });
    if (outcome.result === "not_found") return response.status(404).json({ error: "Order not found." });
    if (outcome.result === "duplicate") {
      return response.status(409).json({ error: "This order was already paid. Any extra payment will be refunded." });
    }
    response.json({
      success: true,
      orderNumber: outcome.order.order_number,
      accessToken: orders.orderAccessToken(deps.config.appSecret, outcome.order.order_number),
      needsReview: outcome.result === "needs_review",
    });
  }, "Could not verify checkout payment", "Could not verify payment. Please contact support."));

  // The customer's own order, by session or by the token in the order link.
  async function loadOwnOrder(request) {
    const orderNumber = String(request.params.orderNumber || "").slice(0, 20);
    const order = await db.one("SELECT * FROM orders WHERE order_number = $1", [orderNumber]);
    if (!order) return null;
    const token = request.query.token || (request.body && request.body.token);
    const ownsBySession = request.user && order.user_id === request.user.id;
    if (ownsBySession || orders.validOrderAccessToken(deps.config.appSecret, order.order_number, token)) return order;
    return null;
  }

  router.get("/:orderNumber", deps.limits.orderLookup, deps.auth.authenticate, asyncRoute(async function (request, response) {
    const order = await loadOwnOrder(request);
    if (!order) return response.status(404).json({ error: "Order not found." });
    const view = await orders.customerOrderView(db, order);
    if (order.payment_method === "razorpay" && order.status === "pending_payment" && deps.razorpay) {
      const payment = await db.one("SELECT razorpay_order_id FROM payments WHERE order_id = $1 AND provider = 'razorpay'", [order.id]);
      if (payment) view.razorpay = { keyId: deps.razorpay.keyId, orderId: payment.razorpay_order_id };
    }
    response.json({ order: view });
  }, "Could not load order", "Could not load the order. Please try again."));

  // Customers can cancel an order only while it is unpaid.
  router.post("/:orderNumber/cancel", deps.limits.orderLookup, deps.auth.authenticate, asyncRoute(async function (request, response) {
    const order = await loadOwnOrder(request);
    if (!order) return response.status(404).json({ error: "Order not found." });
    await orders.cancelOrder(deps, order.id, {
      actorType: "customer",
      actorUserId: request.user ? request.user.id : null,
      reason: "Cancelled by customer",
      allowedStatuses: ["pending_payment"],
    });
    const updated = await db.one("SELECT * FROM orders WHERE id = $1", [order.id]);
    response.json({ order: await orders.customerOrderView(db, updated) });
  }, "Could not cancel order", "Could not cancel the order. Please try again."));

  // Customer reports their bank transfer reference for an approved wholesale order.
  router.post("/:orderNumber/bank-transfer", deps.limits.orderLookup, deps.auth.authenticate, asyncRoute(async function (request, response) {
    const order = await loadOwnOrder(request);
    if (!order) return response.status(404).json({ error: "Order not found." });
    await fulfilment.submitBankTransfer(deps, order.id, request.body && request.body.reference);
    response.json({ success: true, message: "Thank you. We will confirm your order once the payment is verified." });
  }, "Could not record bank transfer", "Could not save your payment reference. Please try again."));

  return router;
}

module.exports = { orderRoutes };
