"use strict";
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");

// Security headers. The Content-Security-Policy is report-only for now: the
// pages still load Tailwind from its CDN and use inline scripts, and the policy
// must be checked against a real Razorpay and Google sign-in flow in a browser
// before it is enforced (planned for Phase 5, once Tailwind is built locally).
function securityHeaders(config) {
  return helmet({
    contentSecurityPolicy: {
      reportOnly: true,
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'self'"],
        formAction: ["'self'"],
        scriptSrc: [
          "'self'",
          "'unsafe-inline'",
          "https://cdn.tailwindcss.com",
          "https://checkout.razorpay.com",
          "https://accounts.google.com/gsi/client",
        ],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://accounts.google.com/gsi/style"],
        fontSrc: ["'self'", "https://fonts.gstatic.com"],
        imgSrc: ["'self'", "data:", "https://lh3.googleusercontent.com", "https://*.razorpay.com"],
        connectSrc: ["'self'", "https://*.razorpay.com", "https://accounts.google.com/gsi/"],
        frameSrc: ["https://*.razorpay.com", "https://accounts.google.com/gsi/"],
      },
    },
    // Google sign-in and Razorpay checkout use popups that must keep a
    // reference to this window.
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
    // Keep the browser default so payment providers still see the site origin.
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    strictTransportSecurity: config.isProduction ? { maxAge: 15552000, includeSubDomains: true } : false,
  });
}

function jsonLimitHandler(_request, response) {
  response.status(429).json({ error: "Too many attempts. Please wait a few minutes and try again." });
}

function emailKey(request) {
  const email = request.body && typeof request.body.email === "string"
    ? request.body.email.trim().toLowerCase().slice(0, 254)
    : "";
  return "email:" + email;
}

// Per-IP and per-account request limits. In-memory, so they apply per server
// process; a shared store is needed if the app is ever run on several servers.
// RATE_LIMIT_MULTIPLIER (ignored in production) lets tests raise the limits.
function createRateLimits(config) {
  const multiplier = config.isProduction ? 1 : config.rateLimitMultiplier;

  function limiter(options) {
    return rateLimit(Object.assign({
      standardHeaders: "draft-8",
      legacyHeaders: false,
      handler: jsonLimitHandler,
    }, options, { limit: options.limit * multiplier }));
  }

  const loginPerIp = limiter({ windowMs: 15 * 60 * 1000, limit: 20 });
  // Failed sign-ins per email address, from any IP; successful ones don't count.
  const loginPerAccount = limiter({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    skipSuccessfulRequests: true,
    keyGenerator: emailKey,
  });

  return {
    login: [loginPerIp, loginPerAccount],
    googleLogin: loginPerIp,
    signup: limiter({ windowMs: 60 * 60 * 1000, limit: 10 }),
    wholesale: limiter({ windowMs: 60 * 60 * 1000, limit: 10 }),
    postalLookup: limiter({ windowMs: 10 * 60 * 1000, limit: 60 }),
    checkout: limiter({ windowMs: 15 * 60 * 1000, limit: 60 }),
    // Emails sent on request (password reset, verification resend).
    emailRequests: limiter({ windowMs: 60 * 60 * 1000, limit: 5 }),
    // Single-use token submissions (verify email, reset password).
    tokens: limiter({ windowMs: 15 * 60 * 1000, limit: 20 }),
    orderLookup: limiter({ windowMs: 15 * 60 * 1000, limit: 120 }),
    admin: limiter({ windowMs: 15 * 60 * 1000, limit: 1500 }),
  };
}

module.exports = { securityHeaders, createRateLimits };

// Cross-origin protection for the API. Browsers send an Origin header on
// cross-site requests; state-changing requests from origins other than this
// site (or CORS_ORIGINS) are refused, which blocks CSRF even if a browser
// ignored SameSite cookies. Allowed extra origins get CORS headers.
function originGuard(config) {
  const allowed = new Set([config.publicBaseUrl].concat(config.corsOrigins));
  return function (request, response, next) {
    const origin = request.get("origin");
    const ownOrigin = request.protocol + "://" + request.get("host");
    const isAllowed = !origin || origin === ownOrigin || allowed.has(origin);
    if (origin && isAllowed && origin !== ownOrigin) {
      response.set("Access-Control-Allow-Origin", origin);
      response.set("Access-Control-Allow-Credentials", "true");
      response.set("Vary", "Origin");
      if (request.method === "OPTIONS") {
        response.set("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE");
        response.set("Access-Control-Allow-Headers", "Content-Type");
        response.set("Access-Control-Max-Age", "600");
        return response.status(204).end();
      }
    }
    if (!isAllowed && !["GET", "HEAD"].includes(request.method)) {
      return response.status(403).json({ error: "Cross-origin requests are not allowed." });
    }
    next();
  };
}

module.exports.originGuard = originGuard;
