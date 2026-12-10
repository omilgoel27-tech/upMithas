"use strict";
// Wholesale quotation flow and admin operations in a real browser.
// Razorpay is MOCKED; shipping uses the mock courier.
const { test, expect } = require("@playwright/test");
const { sql, uniqueEmail, mockRazorpayCheckout, signUpInBrowser, makeStaff } = require("./support");

// Answers window.prompt/confirm dialogs in order.
function answerDialogs(page, answers) {
  const queue = answers.slice();
  const handler = function (dialog) {
    const next = queue.shift();
    if (dialog.type() === "confirm" || next === undefined) dialog.accept();
    else dialog.accept(String(next));
    if (!queue.length) page.off("dialog", handler);
  };
  page.on("dialog", handler);
}

async function signIn(page, email, password) {
  await page.goto("/account.html");
  const form = page.locator("#auth-form");
  await form.getByLabel("Email").fill(email);
  await form.getByLabel("Password").fill(password);
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
}

async function addAddress(page) {
  await page.getByRole("button", { name: "Add an address" }).click();
  const form = page.locator("#address-form");
  await form.getByLabel("Phone").fill("9876543210");
  await form.getByLabel("PIN code").fill("226001");
  await form.getByLabel("Address", { exact: true }).fill("Plot 4, Industrial Area");
  await form.getByLabel("City / district").fill("Lucknow");
  await form.getByLabel("State / UT").fill("Uttar Pradesh");
  await form.getByRole("button", { name: "Save address" }).click();
  await expect(page.locator("#addresses-list")).toContainText("Plot 4");
}

const adminEmail = uniqueEmail("e2e.admin");
const staffEmail = uniqueEmail("e2e.staff");
const buyerEmail = uniqueEmail("e2e.buyer");

test.describe.serial("6 and 7. wholesale quotation and admin operations", function () {
  test("set up admin, staff and buyer accounts", async function ({ browser }) {
    for (const [email, role] of [[adminEmail, "admin"], [staffEmail, "staff"], [buyerEmail, null]]) {
      const page = await browser.newPage();
      await signUpInBrowser(page, role ? "Team " + role : "Wholesale Buyer", email, "e2e-password-1");
      await page.close();
      if (role) await makeStaff(email, role);
    }
    await sql("UPDATE users SET email_verified_at = now() WHERE email = $1", [buyerEmail]);
  });

  test("a buyer sends a wholesale enquiry", async function ({ page }) {
    await signIn(page, buyerEmail, "e2e-password-1");
    await page.goto("/wholesale.html");
    await page.locator("#name").fill("Wholesale Buyer");
    await page.locator("#company").fill("Sweet Shop Pvt Ltd");
    await page.locator("#email").fill(buyerEmail);
    await page.locator("#requirement").selectOption("101-500");
    await page.locator("#message").fill("Need monthly supply of gud.");
    await page.locator("#wholesale-form button[type=submit]").click();
    await expect(page.locator("#form-success")).toBeVisible();
  });

  test("customers and staff see only what their role allows", async function ({ page }) {
    await signIn(page, buyerEmail, "e2e-password-1");
    await expect(page.locator("#admin-link")).toBeHidden();
    await page.goto("/admin.html");
    await expect(page.locator("#admin-view")).toContainText("for UP Mithas staff");
    expect((await page.request.get("/api/admin/orders")).status()).toBe(403);

    await page.goto("/account.html");
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await signIn(page, staffEmail, "e2e-password-1");
    await expect(page.locator("#admin-link")).toBeVisible();
    await page.goto("/admin.html");
    await expect(page.locator("#admin-tabs")).toContainText("Orders");
    await expect(page.locator("#admin-tabs")).not.toContainText("Settings");
    expect((await page.request.get("/api/admin/settings")).status()).toBe(403);
    expect((await page.request.put("/api/admin/settings/checkout", { data: { codEnabled: false } })).status()).toBe(403);
    await page.goto("/admin.html#products");
    await expect(page.locator("#admin-view")).toContainText("Desi Khand");
    await expect(page.getByRole("button", { name: "Adjust stock" })).toHaveCount(0);
  });

  test("admin drafts and sends a quotation from the enquiry", async function ({ page }) {
    await signIn(page, adminEmail, "e2e-password-1");
    await page.goto("/admin.html#enquiries");
    const enquiry = page.locator("tr", { hasText: "Sweet Shop Pvt Ltd" });
    await expect(enquiry).toContainText("101-500 kg/month");
    await enquiry.getByRole("button", { name: "Draft quotation" }).click();
    await expect(page.locator("#admin-view")).toContainText("New quotation");
    const item = page.locator("#admin-view input[placeholder=SKU]").first();
    await item.fill("GUD-1KG");
    await page.locator("#admin-view input[placeholder=Quantity]").first().fill("50");
    await page.locator("#admin-view input[placeholder='Unit price ₹']").first().fill("120");
    await page.locator("#admin-view input[name=shipping]").fill("500");
    await page.getByRole("button", { name: "Create draft" }).click();
    await expect(page.locator("#admin-message")).toContainText("Draft saved");
    const quotations = page.locator("section", { has: page.getByRole("heading", { name: "Quotations" }) });
    const row = quotations.locator("tr", { hasText: buyerEmail }).first();
    await expect(row).toContainText("₹6,500");
    answerDialogs(page, ["10"]);
    await row.getByRole("button", { name: "Send" }).click();
    await expect(page.locator("#admin-message")).toContainText("Quotation sent");
    await expect(quotations.locator("tr", { hasText: buyerEmail }).first()).toContainText("sent");
  });

  test("the buyer accepts by bank transfer and reports the UTR", async function ({ page }) {
    await signIn(page, buyerEmail, "e2e-password-1");
    await addAddress(page);
    const quote = page.locator("#quotes-list article").first();
    await expect(quote).toContainText("Total: ₹6,500");
    await quote.getByLabel("Bank transfer").check();
    await quote.getByRole("button", { name: "Accept and place order" }).click();
    await expect(page).toHaveURL(/order\.html/);
    await expect(page.locator("#order-status")).toHaveText("Awaiting payment");
    await expect(page.locator("#order-note")).toContainText("Please transfer ₹6,500");
    await page.getByLabel("Transaction reference (UTR)").fill("UTR55556666");
    await page.getByRole("button", { name: "Submit reference" }).click();
    await expect(page.locator("#toast")).toContainText("We will confirm your order once the payment is verified");
  });

  test("admin verifies the transfer, adjusts stock, ships and delivers", async function ({ page }) {
    await signIn(page, adminEmail, "e2e-password-1");
    const order = (await sql("SELECT order_number FROM orders WHERE email = $1 AND channel = 'wholesale' ORDER BY id DESC LIMIT 1", [buyerEmail]))[0];
    await page.goto("/admin.html#dashboard");
    await expect(page.locator("#admin-view")).toContainText("Bank transfers to verify");
    await page.goto("/admin.html#orders/" + order.order_number);
    await expect(page.locator("#admin-view")).toContainText("UTR55556666");
    answerDialogs(page, ["6500", ""]);
    await page.getByRole("button", { name: "Verify bank transfer" }).click();
    await expect(page.locator("#admin-message")).toContainText("Payment verified");
    await expect(page.locator("#admin-view")).toContainText("confirmed");

    await page.getByRole("button", { name: "Create shipment" }).click();
    await expect(page.locator("#admin-message")).toContainText("Shipment created");
    await page.getByRole("button", { name: "Simulate in transit" }).click();
    await expect(page.locator("#admin-view")).toContainText("shipped");
    await page.getByRole("button", { name: "Simulate delivered" }).click();
    await expect(page.locator("#admin-view")).toContainText("delivered");

    await page.goto("/admin.html#products");
    const before = (await sql("SELECT on_hand FROM inventory i JOIN product_variants v ON v.id = i.variant_id WHERE v.sku = 'SHAKAR-1KG'"))[0].on_hand;
    answerDialogs(page, ["25", "New batch received"]);
    await page.locator("section", { hasText: "Pure Shakar Powder" }).getByRole("button", { name: "Adjust stock" }).click();
    await expect(page.locator("#admin-message")).toContainText("Stock updated");
    const after = (await sql("SELECT on_hand FROM inventory i JOIN product_variants v ON v.id = i.variant_id WHERE v.sku = 'SHAKAR-1KG'"))[0].on_hand;
    expect(after).toBe(before + 25);
  });

  test("a second quotation is paid online (MOCK Razorpay)", async function ({ page }) {
    const draft = await page.request.post("/api/auth/login", { data: { email: adminEmail, password: "e2e-password-1" } });
    expect(draft.ok()).toBeTruthy();
    const created = await page.request.post("/api/admin/quotations", { data: { customerEmail: buyerEmail, customerName: "Wholesale Buyer", items: [{ sku: "KHAND-1KG", quantity: 20, unitPricePaise: 13000 }] } });
    const id = (await created.json()).quotation.id;
    expect((await page.request.post("/api/admin/quotations/" + id + "/send", { data: { validDays: 5 } })).ok()).toBeTruthy();
    await page.request.post("/api/auth/logout");

    await mockRazorpayCheckout(page, "pay");
    await signIn(page, buyerEmail, "e2e-password-1");
    const quote = page.locator("#quotes-list article", { hasText: "₹2,600" });
    await quote.getByLabel("Pay online").check();
    await quote.getByRole("button", { name: "Accept and place order" }).click();
    await expect(page).toHaveURL(/order\.html/);
    await expect(page.locator("#order-status")).toHaveText("Confirmed");
  });

  test("admin edits settings, policies and sees them on the website", async function ({ page }) {
    await signIn(page, adminEmail, "e2e-password-1");
    await page.goto("/admin.html#settings");
    const business = page.locator("section", { hasText: "Business details" });
    await business.locator("input[name=supportPhone]").fill("+91 90000 00000");
    await business.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("#admin-message")).toContainText("Saved");
    const policies = page.locator("section", { hasText: "Policies shown on the website" });
    await policies.locator("textarea[name=shipping]").fill("E2E test shipping policy text.\n\nSecond paragraph.");
    await policies.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("#admin-message")).toContainText("Saved");

    await page.goto("/policy.html?page=shipping");
    await expect(page.locator("#policy-body")).toContainText("E2E test shipping policy text.");
    await expect(page.locator("#business-details")).toContainText("+91 90000 00000");
    await page.goto("/policy.html?page=privacy");
    await expect(page.locator("#policy-body")).toContainText("has not been published yet");
  });
});
