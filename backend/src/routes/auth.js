"use strict";
const express = require("express");
const { OAuth2Client } = require("google-auth-library");
const { RequestError, asyncRoute } = require("../errors");
const {
  requireAuth, publicUser, hashNewPassword, passwordMatches, validatePasswordStrength,
} = require("../auth");
const {
  requireObject, requireText, optionalText, normalizeEmail, phonePattern, gstinPattern,
} = require("../validation");
const { enqueueEmail } = require("../services/email");
const templates = require("../services/email-templates");

// Verifies a Google Identity Services ID token and returns its claims.
function defaultGoogleVerifier() {
  const client = new OAuth2Client();
  return async function (credential, clientId) {
    const ticket = await client.verifyIdToken({ idToken: credential, audience: clientId });
    return ticket.getPayload();
  };
}

const passwordRule = "Password must be between 10 and 128 characters.";

function authRoutes(deps) {
  const db = deps.db;
  const auth = deps.auth;
  const config = deps.config;
  const limits = deps.limits;
  const settings = deps.settings;
  const verifyGoogleCredential = deps.verifyGoogleCredential || defaultGoogleVerifier();
  const router = express.Router();

  async function sendVerification(executor, user) {
    const token = await auth.issueToken(executor, user, "verify_email");
    const business = await settings.get("business", executor);
    await enqueueEmail(executor, templates.verifyEmail(business, user, config.publicBaseUrl + "/account.html?verify=" + token));
  }

  router.get("/config", function (_request, response) {
    response.json({ googleClientId: config.googleClientId });
  });

  router.get("/me", auth.authenticate, function (request, response) {
    response.json({ user: request.user ? publicUser(request.user) : null });
  });

  router.post("/signup", limits.signup, asyncRoute(async function (request, response) {
    const body = requireObject(request.body, "Please provide your name, email, and password.");
    const name = requireText(body.name, "name", 100);
    const email = normalizeEmail(body.email);
    if (!validatePasswordStrength(body.password)) throw new RequestError(passwordRule);
    const password = await hashNewPassword(body.password);
    const user = await db.transaction(async function (tx) {
      const created = await tx.one(
        `INSERT INTO users (name, email, password_salt, password_hash) VALUES ($1, $2, $3, $4)
         ON CONFLICT (email) DO NOTHING RETURNING *`,
        [name, email, password.salt, password.hash]
      );
      if (!created) throw new RequestError("An account with this email already exists. Try signing in or resetting your password.", 409);
      await sendVerification(tx, created);
      await auth.createSession(response, created.id, tx);
      return created;
    });
    response.status(201).json({ user: publicUser(user) });
  }, "Could not create customer account", "Could not create your account. Please try again."));

  router.post("/login", limits.login, asyncRoute(async function (request, response) {
    const body = requireObject(request.body, "Please enter your email and password.");
    const email = normalizeEmail(body.email);
    if (typeof body.password !== "string" || body.password.length > 128) {
      throw new RequestError("Email or password is incorrect.");
    }
    const user = await db.one("SELECT * FROM users WHERE email = $1", [email]);
    const matches = await passwordMatches(user, body.password);
    if (!matches || user.disabled_at) {
      return response.status(401).json({ error: "Email or password is incorrect." });
    }
    await auth.createSession(response, user.id);
    response.json({ user: publicUser(user) });
  }, "Could not sign in customer", "Could not sign in. Please try again."));

  router.post("/google", limits.googleLogin, asyncRoute(async function (request, response) {
    const clientId = config.googleClientId;
    const credential = request.body && request.body.credential;
    if (!clientId) return response.status(503).json({ error: "Google sign-in is not configured yet." });
    if (typeof credential !== "string" || credential.length > 10000) {
      throw new RequestError("Google sign-in could not be completed.");
    }
    let claims;
    try {
      claims = await verifyGoogleCredential(credential, clientId);
    } catch (_verificationError) {
      return response.status(401).json({ error: "Google sign-in could not be verified. Please try again." });
    }
    if (!claims || typeof claims.sub !== "string" || claims.email_verified !== true) {
      return response.status(401).json({ error: "Google could not verify this email address." });
    }
    const email = normalizeEmail(claims.email);
    const name = typeof claims.name === "string" && claims.name.trim() ? claims.name.trim().slice(0, 100) : email.slice(0, 100);

    const outcome = await db.transaction(async function (tx) {
      let user = await tx.one("SELECT * FROM users WHERE google_sub = $1 FOR UPDATE", [claims.sub]);
      let passwordRemoved = false;
      if (!user) {
        user = await tx.one("SELECT * FROM users WHERE email = $1 FOR UPDATE", [email]);
        if (user && user.google_sub && user.google_sub !== claims.sub) {
          throw new RequestError("This email is already linked to another Google account.", 409);
        }
        if (user) {
          // Google has proved this person controls the email address. If the
          // existing account has a password but its email was never verified,
          // whoever set that password may not own the address (account
          // pre-hijacking): remove the password and end all its sessions. The
          // owner can set a password later with "Forgot password".
          passwordRemoved = Boolean(user.password_hash) && !user.email_verified_at;
          if (passwordRemoved) {
            user = await tx.one(
              `UPDATE users SET google_sub = $1, email_verified_at = now(), password_salt = NULL, password_hash = NULL
               WHERE id = $2 RETURNING *`,
              [claims.sub, user.id]
            );
            await auth.revokeSessions(user.id, null, tx);
          } else {
            user = await tx.one(
              "UPDATE users SET google_sub = $1, email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $2 RETURNING *",
              [claims.sub, user.id]
            );
          }
        } else {
          user = await tx.one(
            "INSERT INTO users (name, email, google_sub, email_verified_at) VALUES ($1, $2, $3, now()) RETURNING *",
            [name, email, claims.sub]
          );
        }
      }
      if (user.disabled_at) throw new RequestError("This account has been disabled. Please contact us.", 403);
      await auth.createSession(response, user.id, tx);
      return { user: user, passwordRemoved: passwordRemoved };
    });
    response.json({ user: publicUser(outcome.user), passwordRemoved: outcome.passwordRemoved });
  }, "Could not sign in with Google", "Could not sign in with Google. Please try again."));

  router.post("/logout", asyncRoute(async function (request, response) {
    await auth.destroySession(request, response);
    response.json({ success: true });
  }, "Could not sign out customer", "Could not sign out. Please try again."));

  router.post("/logout-all", auth.authenticate, asyncRoute(async function (request, response) {
    if (!requireAuth(request, response)) return;
    await auth.revokeSessions(request.user.id, null);
    auth.clearCookie(response);
    response.json({ success: true });
  }, "Could not sign out everywhere", "Could not sign out. Please try again."));

  router.post("/verify-email", limits.tokens, asyncRoute(async function (request, response) {
    const token = request.body && request.body.token;
    const user = await db.transaction(async function (tx) {
      const owner = await auth.consumeToken(tx, token, "verify_email");
      if (!owner) return null;
      return tx.one("UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1 RETURNING *", [owner.id]);
    });
    if (!user) throw new RequestError("This confirmation link is invalid or has expired. Please request a new one.");
    response.json({ user: publicUser(user) });
  }, "Could not verify email", "Could not confirm your email. Please try again."));

  router.post("/resend-verification", limits.emailRequests, auth.authenticate, asyncRoute(async function (request, response) {
    if (!requireAuth(request, response)) return;
    if (request.user.email_verified_at) return response.json({ success: true, alreadyVerified: true });
    await db.transaction(function (tx) { return sendVerification(tx, request.user); });
    response.json({ success: true });
  }, "Could not resend verification", "Could not send the email. Please try again."));

  // Always answers the same way so it cannot be used to discover accounts.
  router.post("/forgot-password", limits.emailRequests, asyncRoute(async function (request, response) {
    const body = requireObject(request.body, "Please enter your email address.");
    const email = normalizeEmail(body.email);
    await db.transaction(async function (tx) {
      const user = await tx.one("SELECT * FROM users WHERE email = $1 AND disabled_at IS NULL", [email]);
      if (!user) return;
      const token = await auth.issueToken(tx, user, "reset_password");
      const business = await settings.get("business", tx);
      await enqueueEmail(tx, templates.resetPassword(business, user, config.publicBaseUrl + "/account.html?reset=" + token));
    });
    response.json({ success: true, message: "If an account exists for this email, we have sent a password reset link." });
  }, "Could not start password reset", "Could not send the reset email. Please try again."));

  // Setting a password from an emailed link proves control of the address:
  // the email becomes verified and every existing session is ended.
  router.post("/reset-password", limits.tokens, asyncRoute(async function (request, response) {
    const body = requireObject(request.body, "Invalid request.");
    if (!validatePasswordStrength(body.password)) throw new RequestError(passwordRule);
    const password = await hashNewPassword(body.password);
    const user = await db.transaction(async function (tx) {
      const owner = await auth.consumeToken(tx, body.token, "reset_password");
      if (!owner) return null;
      const updated = await tx.one(
        `UPDATE users SET password_salt = $2, password_hash = $3, email_verified_at = COALESCE(email_verified_at, now())
         WHERE id = $1 RETURNING *`,
        [owner.id, password.salt, password.hash]
      );
      await auth.revokeSessions(owner.id, null, tx);
      await auth.createSession(response, owner.id, tx);
      return updated;
    });
    if (!user) throw new RequestError("This reset link is invalid or has expired. Please request a new one.");
    response.json({ user: publicUser(user) });
  }, "Could not reset password", "Could not reset your password. Please try again."));

  router.post("/change-password", limits.login, auth.authenticate, asyncRoute(async function (request, response) {
    if (!requireAuth(request, response)) return;
    const body = requireObject(request.body, "Invalid request.");
    if (!validatePasswordStrength(body.newPassword)) throw new RequestError(passwordRule);
    if (request.user.password_hash) {
      const current = typeof body.currentPassword === "string" ? body.currentPassword.slice(0, 128) : "";
      if (!(await passwordMatches(request.user, current))) {
        return response.status(401).json({ error: "Your current password is incorrect." });
      }
    } else if (!request.user.email_verified_at) {
      throw new RequestError("Please confirm your email address before setting a password.", 403);
    }
    const password = await hashNewPassword(body.newPassword);
    await db.transaction(async function (tx) {
      await tx.query("UPDATE users SET password_salt = $2, password_hash = $3 WHERE id = $1", [request.user.id, password.salt, password.hash]);
      await auth.revokeSessions(request.user.id, request, tx);
    });
    response.json({ success: true });
  }, "Could not change password", "Could not change your password. Please try again."));

  router.put("/profile", auth.authenticate, asyncRoute(async function (request, response) {
    if (!requireAuth(request, response)) return;
    const body = requireObject(request.body, "Please provide valid profile details.");
    const name = requireText(body.name, "name", 100);
    const phone = optionalText(body.phone);
    if (phone && !phonePattern.test(phone)) throw new RequestError("Please provide a valid phone number.");
    const customerType = body.customerType === undefined ? request.user.customer_type : body.customerType;
    if (!["individual", "business"].includes(customerType)) throw new RequestError("Please choose individual or business.");
    const companyName = body.companyName === undefined ? request.user.company_name : optionalText(body.companyName);
    const gstin = body.gstin === undefined ? request.user.gstin : optionalText(body.gstin).toUpperCase();
    if (companyName.length > 150) throw new RequestError("Company name is too long.");
    if (gstin && !gstinPattern.test(gstin)) throw new RequestError("Please enter a valid 15-character GSTIN.");
    if (customerType === "business" && !companyName) throw new RequestError("Please enter your company name.");

    const user = await db.transaction(async function (tx) {
      const updated = await tx.one(
        `UPDATE users SET name = $2, phone = $3, customer_type = $4, company_name = $5, gstin = $6
         WHERE id = $1 RETURNING *`,
        [request.user.id, name, phone, customerType, companyName, gstin]
      );
      // Older account pages send a single address with the profile.
      if (["address", "city", "state", "postalCode"].some(function (field) { return optionalText(body[field]); })) {
        await deps.addresses.saveDefaultFromProfile(tx, updated, body);
      }
      return updated;
    });
    const address = await deps.addresses.defaultAddress(db, user.id);
    response.json({ user: Object.assign(publicUser(user), legacyAddressFields(address)) });
  }, "Could not update customer profile", "Could not save your profile. Please try again."));

  return router;
}

function legacyAddressFields(address) {
  return {
    address: address ? address.line1 : "",
    city: address ? address.city : "",
    state: address ? address.state : "",
    postalCode: address ? address.postalCode : "",
  };
}

module.exports = { authRoutes, legacyAddressFields };
