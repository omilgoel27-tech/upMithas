"use strict";
const path = require("node:path");

const backendDirectory = path.join(__dirname, "..");

// TRUST_PROXY must match the hosting setup so client IPs (used for rate
// limiting) are read correctly: unset when the app is reached directly, or
// e.g. "1" / "loopback" behind one reverse proxy.
function parseTrustProxy(value) {
  if (value === undefined || value === "" || value === "false") return false;
  if (value === "true") return true;
  if (/^[0-9]+$/.test(value)) return Number(value);
  return value;
}

// Reads configuration from environment variables once, at startup.
function loadConfig(env) {
  env = env || process.env;
  return {
    port: Number(env.PORT) || 3000,
    isProduction: env.NODE_ENV === "production",
    databasePath: path.resolve(backendDirectory, env.DATABASE_PATH || "data/orders.db"),
    frontendDirectory: path.join(backendDirectory, "..", "frontend"),
    googleClientId: env.GOOGLE_CLIENT_ID || "",
    postalLookupUrl: env.POSTAL_LOOKUP_URL || "https://api.postalpincode.in/pincode/",
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    rateLimitMultiplier: Math.max(1, Number(env.RATE_LIMIT_MULTIPLIER) || 1),
    razorpay: {
      keyId: env.RAZORPAY_KEY_ID || "",
      keySecret: env.RAZORPAY_KEY_SECRET || "",
    },
  };
}

module.exports = { loadConfig };
