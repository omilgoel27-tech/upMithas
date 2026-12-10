"use strict";
const crypto = require("node:crypto");
const { Client } = require("pg");
const { expect } = require("@playwright/test");

async function sql(text, params) {
  const client = new Client({ connectionString: process.env.E2E_DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, params)).rows;
  } finally {
    await client.end();
  }
}

let counter = 0;
function uniqueEmail(prefix) {
  counter += 1;
  return prefix + "." + Date.now() + "." + counter + "@example.com";
}

async function latestToken(email, template, param) {
  const rows = await sql("SELECT text_body FROM email_outbox WHERE to_email = $1 AND template = $2 ORDER BY id DESC LIMIT 1", [email, template]);
  const match = rows[0] && new RegExp("[?&]" + param + "=([A-Za-z0-9_-]+)").exec(rows[0].text_body);
  return match && match[1];
}

// MOCK of Razorpay Checkout for the browser: when the shop opens it, it
// immediately "pays" and calls the handler with a correctly signed response
// (same HMAC Razorpay uses, with the e2e-only test secret).
async function mockRazorpayCheckout(page, behaviour) {
  const secret = process.env.E2E_RAZORPAY_SECRET;
  await page.route("https://checkout.razorpay.com/v1/checkout.js", function (route) {
    route.fulfill({
      contentType: "application/javascript",
      body: "(" + function (secretValue, mode) {
        window.__razorpayOpened = [];
        function hex(buffer) { return Array.from(new Uint8Array(buffer)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join(""); }
        window.Razorpay = function (options) {
          const handlers = {};
          this.on = function (name, fn) { handlers[name] = fn; };
          this.open = function () {
            window.__razorpayOpened.push({ orderId: options.order_id, amount: options.amount, key: options.key });
            if (mode === "dismiss") { setTimeout(function () { options.modal.ondismiss(); }, 50); return; }
            const paymentId = "pay_e2e" + Date.now();
            crypto.subtle.importKey("raw", new TextEncoder().encode(secretValue), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
              .then(function (key) { return crypto.subtle.sign("HMAC", key, new TextEncoder().encode(options.order_id + "|" + paymentId)); })
              .then(function (sig) { options.handler({ razorpay_payment_id: paymentId, razorpay_order_id: options.order_id, razorpay_signature: hex(sig) }); });
          };
        };
      }.toString() + ")(" + JSON.stringify(secret) + "," + JSON.stringify(behaviour || "pay") + ");",
    });
  });
}

async function signUpInBrowser(page, name, email, password) {
  await page.goto("/account.html");
  await page.getByRole("button", { name: "Create an account" }).click();
  const form = page.locator("#auth-form");
  await form.getByLabel("Full name").fill(name);
  await form.getByLabel("Email").fill(email);
  await form.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
}

async function makeStaff(email, role) {
  await sql("UPDATE users SET role = $2, email_verified_at = COALESCE(email_verified_at, now()) WHERE email = $1", [email, role]);
}

function webhookSignature(body) {
  return crypto.createHmac("sha256", "e2e_webhook_secret").update(body).digest("hex");
}

module.exports = { sql, uniqueEmail, latestToken, mockRazorpayCheckout, signUpInBrowser, makeStaff, webhookSignature };
