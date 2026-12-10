"use strict";
const crypto = require("node:crypto");
const express = require("express");
const orders = require("../services/orders");

function validWebhookSignature(secret, rawBody, signature) {
  if (typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest();
  const received = Buffer.from(signature, "hex");
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

// Razorpay webhooks. Each event is stored once (by event ID) before it is
// processed, so retries and duplicates are harmless. A processing error
// returns 500 so Razorpay retries later.
function webhookRoutes(deps) {
  const db = deps.db;
  const router = express.Router();
  const handlers = deps.webhookHandlers || {};

  router.post("/razorpay", express.raw({ type: "*/*", limit: "1mb" }), async function (request, response) {
    const secret = deps.config.razorpay.webhookSecret;
    if (!secret) return response.status(503).json({ error: "Webhooks are not configured." });
    const rawBody = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    if (!validWebhookSignature(secret, rawBody, request.get("x-razorpay-signature"))) {
      request.log && request.log.warn("Rejected Razorpay webhook with an invalid signature");
      return response.status(400).json({ error: "Invalid signature." });
    }
    let event;
    try {
      event = JSON.parse(rawBody.toString("utf8"));
    } catch (_error) {
      return response.status(400).json({ error: "Invalid payload." });
    }
    const eventId = String(request.get("x-razorpay-event-id") || crypto.createHash("sha256").update(rawBody).digest("hex")).slice(0, 128);
    const eventType = typeof event.event === "string" ? event.event.slice(0, 100) : "unknown";

    try {
      await db.query(
        `INSERT INTO webhook_events (provider, event_id, event_type, payload) VALUES ('razorpay', $1, $2, $3)
         ON CONFLICT (provider, event_id) DO NOTHING`,
        [eventId, eventType, event]
      );
      const stored = await db.one("SELECT id, processed_at FROM webhook_events WHERE provider = 'razorpay' AND event_id = $1", [eventId]);
      if (stored.processed_at) return response.json({ status: "duplicate" });

      const payload = event.payload || {};
      const payment = payload.payment && payload.payment.entity;
      let outcome = "ignored";
      if ((eventType === "payment.captured" || eventType === "order.paid") && payment && payment.order_id) {
        outcome = (await orders.recordRazorpayCapture(deps, {
          razorpayOrderId: payment.order_id, razorpayPaymentId: payment.id, method: payment.method, source: "webhook",
        })).result;
      } else if (eventType === "payment.failed" && payment && payment.order_id) {
        outcome = (await orders.recordRazorpayFailure(deps, {
          razorpayOrderId: payment.order_id, razorpayPaymentId: payment.id,
          errorCode: payment.error_code, errorDescription: payment.error_description, source: "webhook",
        })).result;
      } else if (handlers[eventType]) {
        outcome = await handlers[eventType](payload);
      }
      await db.query("UPDATE webhook_events SET processed_at = now(), error = '' WHERE id = $1", [stored.id]);
      response.json({ status: "processed", outcome: outcome });
    } catch (error) {
      (request.log || console).error({ err: error, eventType: eventType }, "Razorpay webhook processing failed");
      await db.query("UPDATE webhook_events SET error = $2 WHERE provider = 'razorpay' AND event_id = $1", [eventId, String(error.message).slice(0, 500)]).catch(function () {});
      response.status(500).json({ error: "Processing failed." });
    }
  });

  return router;
}

module.exports = { webhookRoutes, validWebhookSignature };
