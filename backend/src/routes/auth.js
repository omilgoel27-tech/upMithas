"use strict";
const crypto = require("node:crypto");
const express = require("express");
const { OAuth2Client } = require("google-auth-library");
const { RequestError, sendError } = require("../errors");
const { requireAuth, passwordHash, publicUser } = require("../auth");
const { requireObject, requireText, optionalText, normalizeEmail, phonePattern, postalCodePattern } = require("../validation");

// Verifies a Google Identity Services ID token and returns its claims.
function defaultGoogleVerifier() {
  const client = new OAuth2Client();
  return async function (credential, clientId) {
    const ticket = await client.verifyIdToken({ idToken: credential, audience: clientId });
    return ticket.getPayload();
  };
}

function authRoutes(deps) {
  const db = deps.db;
  const auth = deps.auth;
  const config = deps.config;
  const limits = deps.limits;
  const verifyGoogleCredential = deps.verifyGoogleCredential || defaultGoogleVerifier();
  const router = express.Router();

  router.get("/config", function (_request, response) {
    response.json({ googleClientId: config.googleClientId });
  });

  router.get("/me", auth.authenticate, function (request, response) {
    response.json({ user: request.user ? publicUser(request.user) : null });
  });

  router.post("/signup", limits.signup, async function (request, response) {
    try {
      const body = requireObject(request.body, "Please provide your name, email, and password.");
      const name = requireText(body.name, "name", 100);
      const email = normalizeEmail(body.email);
      if (typeof body.password !== "string" || body.password.length < 10 || body.password.length > 128) {
        throw new RequestError("Password must be between 10 and 128 characters.");
      }
      const existing = await db.get("SELECT id FROM users WHERE email = ?", [email]);
      if (existing) return response.status(409).json({ error: "An account with this email already exists." });

      const salt = crypto.randomBytes(16);
      const hash = await passwordHash(body.password, salt);
      const result = await db.run(
        "INSERT INTO users (name, email, password_salt, password_hash) VALUES (?, ?, ?, ?)",
        [name, email, salt.toString("hex"), hash.toString("hex")]
      );
      const user = await db.get("SELECT * FROM users WHERE id = ?", [result.lastID]);
      await auth.createSession(response, user.id);
      response.status(201).json({ user: publicUser(user) });
    } catch (error) {
      sendError(response, error, "Could not create customer account:", "Could not create your account. Please try again.");
    }
  });

  router.post("/login", limits.login, async function (request, response) {
    try {
      const body = requireObject(request.body, "Please enter your email and password.");
      const email = normalizeEmail(body.email);
      if (typeof body.password !== "string" || body.password.length > 128) {
        throw new RequestError("Email or password is incorrect.");
      }
      const user = await db.get("SELECT * FROM users WHERE email = ?", [email]);
      if (!user || !user.password_salt || !user.password_hash) {
        return response.status(401).json({ error: "Email or password is incorrect." });
      }
      const hash = await passwordHash(body.password, Buffer.from(user.password_salt, "hex"));
      const expectedHash = Buffer.from(user.password_hash, "hex");
      if (hash.length !== expectedHash.length || !crypto.timingSafeEqual(hash, expectedHash)) {
        return response.status(401).json({ error: "Email or password is incorrect." });
      }
      await auth.createSession(response, user.id);
      response.json({ user: publicUser(user) });
    } catch (error) {
      sendError(response, error, "Could not sign in customer:", "Could not sign in. Please try again.");
    }
  });

  router.post("/google", limits.googleLogin, async function (request, response) {
    try {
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
      const name = typeof claims.name === "string" && claims.name.trim()
        ? claims.name.trim().slice(0, 100)
        : email.slice(0, 100);
      let user = await db.get("SELECT * FROM users WHERE google_sub = ?", [claims.sub]);
      if (!user) {
        user = await db.get("SELECT * FROM users WHERE email = ?", [email]);
        if (user && user.google_sub && user.google_sub !== claims.sub) {
          return response.status(409).json({ error: "This email is already linked to another Google account." });
        }
        if (user) {
          // Google has proved this person controls the email address. If the
          // existing account has a password but its email was never verified,
          // whoever set that password may not own the address (account
          // pre-hijacking), so the password and all its sessions are removed.
          // The owner can set a new password later through password reset.
          const unverifiedPassword = Boolean(user.password_hash) && !user.email_verified_at;
          if (unverifiedPassword) {
            await db.run(
              `UPDATE users SET google_sub = ?, email_verified_at = CURRENT_TIMESTAMP,
               password_salt = NULL, password_hash = NULL WHERE id = ?`,
              [claims.sub, user.id]
            );
            await db.run("DELETE FROM auth_sessions WHERE user_id = ?", [user.id]);
          } else {
            await db.run(
              "UPDATE users SET google_sub = ?, email_verified_at = COALESCE(email_verified_at, CURRENT_TIMESTAMP) WHERE id = ?",
              [claims.sub, user.id]
            );
          }
          user = await db.get("SELECT * FROM users WHERE id = ?", [user.id]);
        } else {
          const result = await db.run(
            "INSERT INTO users (name, email, google_sub, email_verified_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)",
            [name, email, claims.sub]
          );
          user = await db.get("SELECT * FROM users WHERE id = ?", [result.lastID]);
        }
      }
      await auth.createSession(response, user.id);
      response.json({ user: publicUser(user) });
    } catch (error) {
      sendError(response, error, "Could not sign in with Google:", "Could not sign in with Google. Please try again.");
    }
  });

  router.post("/logout", async function (request, response) {
    try {
      await auth.destroySession(request, response);
      response.json({ success: true });
    } catch (error) {
      sendError(response, error, "Could not sign out customer:", "Could not sign out. Please try again.");
    }
  });

  router.put("/profile", auth.authenticate, async function (request, response) {
    try {
      if (!requireAuth(request, response)) return;
      const body = requireObject(request.body, "Please provide valid profile details.");
      const name = requireText(body.name, "name", 100);
      const phone = optionalText(body.phone);
      const address = optionalText(body.address);
      const city = optionalText(body.city);
      const state = optionalText(body.state);
      const postalCode = optionalText(body.postalCode);
      if (phone && !phonePattern.test(phone)) {
        throw new RequestError("Please provide a valid phone number.");
      }
      if (address.length > 250 || city.length > 100 || state.length > 100) {
        throw new RequestError("One or more profile fields are too long.");
      }
      if (postalCode && !postalCodePattern.test(postalCode)) {
        throw new RequestError("Please provide a valid 6-digit PIN code.");
      }
      await db.run(
        `UPDATE users SET name = ?, phone = ?, address = ?, city = ?, state = ?, postal_code = ?
         WHERE id = ?`,
        [name, phone, address, city, state, postalCode, request.user.id]
      );
      const user = await db.get("SELECT * FROM users WHERE id = ?", [request.user.id]);
      response.json({ user: publicUser(user) });
    } catch (error) {
      sendError(response, error, "Could not update customer profile:", "Could not save your profile. Please try again.");
    }
  });

  return router;
}

module.exports = { authRoutes };
