"use strict";
const path = require("node:path");

const backendDirectory = path.join(__dirname, "..");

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
    razorpay: {
      keyId: env.RAZORPAY_KEY_ID || "",
      keySecret: env.RAZORPAY_KEY_SECRET || "",
    },
  };
}

module.exports = { loadConfig };
