"use strict";
const crypto = require("node:crypto");

const sessionCookieName = "upmithas_session";
const sessionDurationSeconds = 30 * 24 * 60 * 60;
const sessionTokenPattern = /^[A-Za-z0-9_-]{40,50}$/;

function passwordHash(password, salt) {
  return new Promise(function (resolve, reject) {
    crypto.scrypt(password, salt, 64, function (error, derivedKey) {
      if (error) reject(error);
      else resolve(derivedKey);
    });
  });
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function parseCookies(header) {
  const cookies = {};
  (header || "").split(";").forEach(function (part) {
    const separator = part.indexOf("=");
    if (separator < 0) return;
    const name = part.slice(0, separator).trim();
    if (name) cookies[name] = part.slice(separator + 1).trim();
  });
  return cookies;
}

function sessionToken(request) {
  const token = parseCookies(request.headers.cookie)[sessionCookieName];
  return token && sessionTokenPattern.test(token) ? token : null;
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone || "",
    address: user.address || "",
    city: user.city || "",
    state: user.state || "",
    postalCode: user.postal_code || "",
  };
}

// Session handling bound to a database and configuration.
function createAuth(db, config) {
  const secure = config.isProduction ? "; Secure" : "";

  async function createSession(response, userId) {
    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + sessionDurationSeconds * 1000)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
    await db.run("INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)", [
      hashToken(token),
      userId,
      expiresAt,
    ]);
    response.setHeader(
      "Set-Cookie",
      sessionCookieName + "=" + token + "; Max-Age=" + sessionDurationSeconds + "; Path=/; HttpOnly; SameSite=Lax" + secure
    );
  }

  async function destroySession(request, response) {
    const token = sessionToken(request);
    if (token) await db.run("DELETE FROM auth_sessions WHERE token_hash = ?", [hashToken(token)]);
    response.setHeader("Set-Cookie", sessionCookieName + "=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax" + secure);
  }

  // Middleware: sets request.user when a valid, unexpired session cookie is sent.
  async function authenticate(request, _response, next) {
    try {
      const token = sessionToken(request);
      if (token) {
        request.user = await db.get(
          `SELECT users.* FROM auth_sessions
           JOIN users ON users.id = auth_sessions.user_id
           WHERE auth_sessions.token_hash = ? AND auth_sessions.expires_at > CURRENT_TIMESTAMP`,
          [hashToken(token)]
        );
      }
      next();
    } catch (error) {
      next(error);
    }
  }

  function deleteExpiredSessions() {
    return db.run("DELETE FROM auth_sessions WHERE expires_at <= CURRENT_TIMESTAMP");
  }

  return { createSession, destroySession, authenticate, deleteExpiredSessions };
}

function requireAuth(request, response) {
  if (!request.user) {
    response.status(401).json({ error: "Please sign in to continue." });
    return false;
  }
  return true;
}

module.exports = { createAuth, requireAuth, passwordHash, publicUser };
