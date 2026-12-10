"use strict";
const express = require("express");
const { requireAuth } = require("../auth");
const { sendError } = require("../errors");

function accountRoutes(deps) {
  const db = deps.db;
  const router = express.Router();

  router.get("/orders", deps.auth.authenticate, async function (request, response) {
    try {
      if (!requireAuth(request, response)) return;
      const rows = await db.all(
        `SELECT razorpay_order_id, amount_paise, currency, status, items, created_at, paid_at
         FROM checkout_orders WHERE user_id = ? ORDER BY id DESC`,
        [request.user.id]
      );
      response.json({
        orders: rows.map(function (order) {
          return {
            orderId: order.razorpay_order_id,
            amount: order.amount_paise,
            currency: order.currency,
            status: order.status,
            items: JSON.parse(order.items),
            createdAt: order.created_at,
            paidAt: order.paid_at,
          };
        }),
      });
    } catch (error) {
      sendError(response, error, "Could not load customer orders:", "Could not load your orders. Please try again.");
    }
  });

  return router;
}

module.exports = { accountRoutes };
