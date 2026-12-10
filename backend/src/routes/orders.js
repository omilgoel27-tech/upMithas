"use strict";
const crypto = require("node:crypto");
const express = require("express");
const { RequestError, sendError } = require("../errors");
const { priceCart } = require("../catalog");
const { requireObject, validateAddress } = require("../validation");
const { validPaymentSignature } = require("../payments/razorpay");

function orderRoutes(deps) {
  const db = deps.db;
  const gateway = deps.razorpay;
  const router = express.Router();

  router.post("/create", deps.limits.checkout, deps.auth.authenticate, async function (request, response) {
    try {
      const body = requireObject(request.body, "Invalid checkout details.");
      const cart = priceCart(body.items);
      const deliveryAddress = validateAddress(body.deliveryAddress);
      const billingAddress = validateAddress(body.billingAddress);
      if (!gateway) {
        return response.status(503).json({ error: "Online payment is not configured yet." });
      }
      const providerOrder = await gateway.client.orders.create({
        amount: cart.amountPaise,
        currency: "INR",
        receipt: "upm_" + Date.now() + "_" + crypto.randomBytes(4).toString("hex"),
      });

      await db.run(
        `INSERT INTO checkout_orders (
          razorpay_order_id, user_id, amount_paise, currency, status, items,
          delivery_address, billing_address
        ) VALUES (?, ?, ?, ?, 'created', ?, ?, ?)`,
        [
          providerOrder.id,
          request.user ? request.user.id : null,
          cart.amountPaise,
          "INR",
          JSON.stringify(cart.items),
          JSON.stringify(deliveryAddress),
          JSON.stringify(billingAddress),
        ]
      );

      response.status(201).json({
        keyId: gateway.keyId,
        orderId: providerOrder.id,
        amount: cart.amountPaise,
        currency: "INR",
      });
    } catch (error) {
      sendError(response, error, "Could not create checkout order:", "Could not start payment. Please try again.", 502);
    }
  });

  router.post("/verify", async function (request, response) {
    try {
      if (!gateway) {
        return response.status(503).json({ error: "Online payment is not configured yet." });
      }
      const body = request.body;
      const orderId = body && body.orderId;
      const paymentId = body && body.paymentId;
      const signature = body && body.signature;
      if (typeof orderId !== "string" || typeof paymentId !== "string" || !paymentId) {
        throw new RequestError("Payment verification details are incomplete.");
      }
      if (!validPaymentSignature(gateway.keySecret, orderId, paymentId, signature)) {
        return response.status(400).json({ error: "Payment verification failed." });
      }

      const order = await db.get("SELECT status, payment_id FROM checkout_orders WHERE razorpay_order_id = ?", [orderId]);
      if (!order) return response.status(404).json({ error: "Order not found." });
      if (order.status === "paid" && order.payment_id === paymentId) {
        return response.json({ success: true });
      }
      if (order.status !== "created") {
        return response.status(409).json({ error: "This order cannot be marked as paid." });
      }

      const result = await db.run(
        `UPDATE checkout_orders
         SET status = 'paid', payment_id = ?, paid_at = CURRENT_TIMESTAMP
         WHERE razorpay_order_id = ? AND status = 'created'`,
        [paymentId, orderId]
      );
      if (result.changes !== 1) {
        return response.status(409).json({ error: "This order could not be verified." });
      }
      response.json({ success: true });
    } catch (error) {
      sendError(response, error, "Could not verify checkout payment:", "Could not verify payment. Please contact support.");
    }
  });

  return router;
}

module.exports = { orderRoutes };
