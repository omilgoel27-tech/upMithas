"use strict";
const crypto = require("node:crypto");

const sessionCookieName = "upmithas_session";
const sessionDurationSeconds = 30 * 24 * 60 * 60;
const sessionTokenPattern = /^[A-Za-z0-9_-]{40,50}$/;
const tokenLifetimes = { verify_email: 48 * 60 * 60 * 1000, reset_password: 60 * 60 * 1000 };

function passwordHash(password, salt) {
  return new Promise(function (resolve, reject) {
    crypto.scrypt(password, salt, 64, function (error, derivedKey) {
      if (error) reject(error);
      else resolve(derivedKey);
    });
  });
}

async function hashNewPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await passwordHash(password, salt);
  return { salt: salt.toString("hex"), hash: hash.toString("hex") };
}

// Compares in constant time. When the account has no password, a dummy hash is
// still computed so response time does not reveal whether an account exists.
const dummySalt = crypto.randomBytes(16);
async function passwordMatches(user, password) {
  if (!user || !user.password_salt || !user.password_hash) {
    await passwordHash(password, dummySalt);
    return false;
  }
  const hash = await passwordHash(password, Buffer.from(user.password_salt, "hex"));
  const expected = Buffer.from(user.password_hash, "hex");
  return hash.length === expected.length && crypto.timingSafeEqual(hash, expected);
}

function validatePasswordStrength(password) {
  return typeof password === "string" && password.length >= 10 && password.length <= 128;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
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
    emailVerified: Boolean(user.email_verified_at),
    hasPassword: Boolean(user.password_hash),
    phone: user.phone || "",
    customerType: user.customer_type,
    companyName: user.company_name || "",
    gstin: user.gstin || "",
    role: user.role,
  };
}

// Session handling bound to a database and configuration.
function createAuth(db, config) {
  const secure = config.isProduction ? "; Secure" : "";

  async function createSession(response, userId, executor) {
    const token = crypto.randomBytes(32).toString("base64url");
    await (executor || db).query(
      "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3))",
      [sha256(token), userId, sessionDurationSeconds]
    );
    response.setHeader(
      "Set-Cookie",
      sessionCookieName + "=" + token + "; Max-Age=" + sessionDurationSeconds + "; Path=/; HttpOnly; SameSite=Lax" + secure
    );
  }

  function clearCookie(response) {
    response.setHeader("Set-Cookie", sessionCookieName + "=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax" + secure);
  }

  async function destroySession(request, response) {
    const token = sessionToken(request);
    if (token) await db.query("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
    clearCookie(response);
  }

  // Ends every session of a user, optionally keeping the current one.
  async function revokeSessions(userId, exceptRequest, executor) {
    const keep = exceptRequest ? sessionToken(exceptRequest) : null;
    await (executor || db).query(
      "DELETE FROM sessions WHERE user_id = $1 AND ($2::text IS NULL OR token_hash <> $2)",
      [userId, keep ? sha256(keep) : null]
    );
  }

  // Middleware: sets request.user for a valid session of an enabled account.
  async function authenticate(request, _response, next) {
    try {
      if (request.user !== undefined) return next();
      request.user = null;
      const token = sessionToken(request);
      if (token) {
        request.user = (await db.one(
          `SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id
           WHERE sessions.token_hash = $1 AND sessions.expires_at > now() AND users.disabled_at IS NULL`,
          [sha256(token)]
        )) || null;
      }
      next();
    } catch (error) {
      next(error);
    }
  }

  function deleteExpiredSessions() {
    return db.query("DELETE FROM sessions WHERE expires_at <= now()").then(function () {
      return db.query("DELETE FROM auth_tokens WHERE expires_at <= now() - interval '7 days'");
    });
  }

  // Issues a single-use token (email verification or password reset). Older
  // unused tokens for the same purpose stop working.
  async function issueToken(executor, user, purpose) {
    const token = crypto.randomBytes(32).toString("base64url");
    await executor.query("UPDATE auth_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL", [user.id, purpose]);
    await executor.query(
      `INSERT INTO auth_tokens (user_id, purpose, token_hash, email, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))`,
      [user.id, purpose, sha256(token), user.email, tokenLifetimes[purpose] / 1000]
    );
    return token;
  }

  // Marks a token used and returns its user, or null if invalid/expired/used or
  // issued for an email address the account no longer has.
  async function consumeToken(executor, token, purpose) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,50}$/.test(token)) return null;
    const row = await executor.one(
      `UPDATE auth_tokens SET used_at = now()
       WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()
       RETURNING user_id, email`,
      [sha256(token), purpose]
    );
    if (!row) return null;
    const user = await executor.one("SELECT * FROM users WHERE id = $1 FOR UPDATE", [row.user_id]);
    if (!user || user.email !== row.email || user.disabled_at) return null;
    return user;
  }

  return { createSession, destroySession, revokeSessions, authenticate, deleteExpiredSessions, issueToken, consumeToken, clearCookie };
}

function requireAuth(request, response) {
  if (!request.user) {
    response.status(401).json({ error: "Please sign in to continue." });
    return false;
  }
  return true;
}

// Middleware factory enforcing roles on the server. Admins can do everything
// staff can.
function requireRole(roles) {
  return function (request, response, next) {
    if (!request.user) return response.status(401).json({ error: "Please sign in to continue." });
    const role = request.user.role;
    if (roles.includes(role) || (role === "admin" && roles.includes("staff"))) return next();
    return response.status(403).json({ error: "You do not have permission to do this." });
  };
}

module.exports = {
  createAuth,
  requireAuth,
  requireRole,
  hashNewPassword,
  passwordMatches,
  validatePasswordStrength,
  publicUser,
  sha256,
};
