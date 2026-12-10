"use strict";
const crypto = require("node:crypto");
const Razorpay = require("razorpay");

// Returns a Razorpay gateway, or null when credentials are not configured.
function createRazorpayGateway(razorpayConfig) {
  const keyId = razorpayConfig.keyId;
  const keySecret = razorpayConfig.keySecret;
  if (!keyId || !keySecret) return null;
  return {
    keyId: keyId,
    keySecret: keySecret,
    client: new Razorpay({ key_id: keyId, key_secret: keySecret }),
  };
}

// Checks the checkout signature Razorpay returns to the browser.
function validPaymentSignature(keySecret, orderId, paymentId, signature) {
  if (typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = crypto
    .createHmac("sha256", keySecret)
    .update(orderId + "|" + paymentId)
    .digest();
  const received = Buffer.from(signature, "hex");
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

module.exports = { createRazorpayGateway, validPaymentSignature };
