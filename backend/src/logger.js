"use strict";
const pino = require("pino");

// Structured JSON logs. Secrets and personal data must never be logged; the
// redact list is a safety net for common field names.
function createLogger(config) {
  return pino({
    level: config.logLevel,
    base: { service: "upmithas" },
    redact: {
      paths: [
        "password", "*.password", "token", "*.token", "secret", "*.secret",
        "req.headers.cookie", "req.headers.authorization", "headers.cookie", "headers.authorization",
        "*.razorpay_signature", "*.signature",
      ],
      censor: "[redacted]",
    },
  });
}

module.exports = { createLogger };
