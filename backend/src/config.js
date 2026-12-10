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

function list(value) {
  return (value || "").split(",").map(function (item) { return item.trim(); }).filter(Boolean);
}

class ConfigError extends Error {}

// Reads configuration from environment variables once, at startup, and
// refuses unsafe production settings.
function loadConfig(env) {
  env = env || process.env;
  const isProduction = env.NODE_ENV === "production";
  const port = Number(env.PORT) || 3000;
  const publicBaseUrl = (env.PUBLIC_BASE_URL || "http://localhost:" + port).replace(/\/+$/, "");

  const config = {
    port: port,
    isProduction: isProduction,
    isTest: env.NODE_ENV === "test",
    logLevel: env.LOG_LEVEL || (env.NODE_ENV === "test" ? "silent" : "info"),
    publicBaseUrl: publicBaseUrl,
    // Extra origins allowed to call the API from a browser (CORS). The site's
    // own origin (PUBLIC_BASE_URL) is always allowed.
    corsOrigins: list(env.CORS_ORIGINS),
    databaseUrl: env.DATABASE_URL || "",
    databaseSsl: env.DATABASE_SSL === "require" ? { rejectUnauthorized: env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false" } : undefined,
    frontendDirectory: path.join(backendDirectory, "..", "frontend"),
    googleClientId: env.GOOGLE_CLIENT_ID || "",
    postalLookupUrl: env.POSTAL_LOOKUP_URL || "https://api.postalpincode.in/pincode/",
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    rateLimitMultiplier: Math.max(1, Number(env.RATE_LIMIT_MULTIPLIER) || 1),
    jobsEnabled: env.JOBS_ENABLED !== "false",
    // Signs order links in emails. Changing it invalidates existing links.
    appSecret: env.APP_SECRET || (isProduction ? "" : "development-only-secret-do-not-use-in-production"),
    razorpay: {
      keyId: env.RAZORPAY_KEY_ID || "",
      keySecret: env.RAZORPAY_KEY_SECRET || "",
      webhookSecret: env.RAZORPAY_WEBHOOK_SECRET || "",
    },
    email: {
      // "log" stores emails in the outbox and logs them without sending
      // (development). "smtp" sends through the configured SMTP server.
      transport: env.EMAIL_TRANSPORT || "log",
      from: env.EMAIL_FROM || "",
      smtp: {
        host: env.SMTP_HOST || "",
        port: Number(env.SMTP_PORT) || 587,
        secure: env.SMTP_SECURE === "true",
        user: env.SMTP_USER || "",
        password: env.SMTP_PASSWORD || "",
      },
    },
    shipping: {
      // "mock" never contacts a courier. "shiprocket" needs credentials.
      provider: env.SHIPPING_PROVIDER || "mock",
      // Mock provider only: PIN codes to treat as not serviceable / no COD.
      mock: { unserviceable: list(env.SHIPPING_MOCK_UNSERVICEABLE), noCod: list(env.SHIPPING_MOCK_NO_COD) },
      shiprocket: {
        baseUrl: (env.SHIPROCKET_BASE_URL || "https://apiv2.shiprocket.in/v1/external").replace(/\/+$/, ""),
        email: env.SHIPROCKET_EMAIL || "",
        password: env.SHIPROCKET_PASSWORD || "",
        webhookToken: env.SHIPROCKET_WEBHOOK_TOKEN || "",
        pickupLocation: env.SHIPROCKET_PICKUP_LOCATION || "",
      },
    },
  };

  validateConfig(config);
  return config;
}

function validateConfig(config) {
  const problems = [];
  if (!config.databaseUrl) problems.push("DATABASE_URL is required.");
  if (!["log", "smtp"].includes(config.email.transport)) problems.push("EMAIL_TRANSPORT must be log or smtp.");
  if (!["mock", "shiprocket"].includes(config.shipping.provider)) problems.push("SHIPPING_PROVIDER must be mock or shiprocket.");
  if (config.razorpay.keyId && !/^rzp_(test|live)_[A-Za-z0-9]+$/.test(config.razorpay.keyId)) {
    problems.push("RAZORPAY_KEY_ID does not look like a Razorpay key.");
  }
  if (config.appSecret.length < 32) problems.push("APP_SECRET must be at least 32 characters.");
  if (config.isProduction) {
    if (!/^https:\/\//.test(config.publicBaseUrl)) problems.push("PUBLIC_BASE_URL must be an https:// URL in production.");
    if (config.email.transport !== "smtp") problems.push("EMAIL_TRANSPORT must be smtp in production.");
    if (!config.email.from) problems.push("EMAIL_FROM is required in production.");
    if (config.razorpay.keyId && !config.razorpay.webhookSecret) {
      problems.push("RAZORPAY_WEBHOOK_SECRET is required in production when Razorpay is enabled.");
    }
  }
  if (config.email.transport === "smtp" && (!config.email.smtp.host || !config.email.from)) {
    problems.push("SMTP_HOST and EMAIL_FROM are required when EMAIL_TRANSPORT=smtp.");
  }
  if (config.shipping.provider === "shiprocket") {
    const s = config.shipping.shiprocket;
    if (!s.email || !s.password || !s.pickupLocation) {
      problems.push("SHIPROCKET_EMAIL, SHIPROCKET_PASSWORD and SHIPROCKET_PICKUP_LOCATION are required for Shiprocket.");
    }
  }
  if (problems.length) throw new ConfigError("Invalid configuration:\n- " + problems.join("\n- "));
}

module.exports = { loadConfig, ConfigError };
