"use strict";
// Gives an existing account the admin or staff role. Run on the server:
//   npm run create-admin -- someone@example.com [admin|staff|customer]
// The account must already exist and have a verified email address.
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const { loadConfig } = require("../src/config");
const { createDatabase } = require("../src/db/pool");

(async function () {
  const email = (process.argv[2] || "").trim().toLowerCase();
  const role = process.argv[3] || "admin";
  if (!email || !["admin", "staff", "customer"].includes(role)) {
    throw new Error("Usage: npm run create-admin -- <email> [admin|staff|customer]");
  }
  const config = loadConfig();
  const db = createDatabase({ connectionString: config.databaseUrl, ssl: config.databaseSsl });
  try {
    const user = await db.one("SELECT id, email_verified_at FROM users WHERE email = $1", [email]);
    if (!user) throw new Error("No account exists for " + email + ". Sign up on the website first.");
    if (!user.email_verified_at) throw new Error("Confirm the email address of " + email + " before granting a role.");
    await db.transaction(async function (tx) {
      await tx.query("UPDATE users SET role = $2 WHERE id = $1", [user.id, role]);
      await tx.query("DELETE FROM sessions WHERE user_id = $1", [user.id]);
      await tx.query("INSERT INTO audit_log (action, entity_type, entity_id, data) VALUES ('role_changed', 'user', $1, $2)", [String(user.id), { role: role, via: "cli" }]);
    });
    console.log(email + " now has the role: " + role + ". They need to sign in again.");
  } finally {
    await db.close();
  }
})().catch(function (error) {
  console.error(error.message);
  process.exitCode = 1;
});
