"use strict";
// Customer journeys in a real Chromium browser. Razorpay is MOCKED.
const { test, expect } = require("@playwright/test");
const { sql, uniqueEmail, latestToken, mockRazorpayCheckout, signUpInBrowser } = require("./support");

const consoleErrors = [];
test.beforeEach(async function ({ page }) {
  page.on("pageerror", function (error) { consoleErrors.push(page.url() + " :: " + error.message); });
});
test.afterAll(function () {
  if (consoleErrors.length) console.log("JavaScript errors seen:\n" + consoleErrors.join("\n"));
});

async function addressForm(page, values) {
  const form = page.locator("#checkout-form");
  await form.locator("input[name=name]").fill(values.name || "Asha Verma");
  await form.locator("input[name=email]").fill(values.email);
  await form.locator("input[name=phone]").fill("9876543210");
  await form.locator("textarea[name=address]").fill("12 MG Road");
  await form.locator("input[name=postalCode]").fill(values.postalCode || "226001");
  await form.locator("input[name=city]").fill("Lucknow");
  await form.locator("select[name=state]").selectOption("Uttar Pradesh");
}

async function addFirstProductToCart(page, name) {
  await page.goto("/shop.html");
  const card = page.locator("article[data-category]", { hasText: name });
  await card.getByRole("button", { name: "Add to Cart" }).click();
  await expect(page.locator("#cart-drawer")).not.toHaveClass(/translate-x-full/);
}

test.describe("1. registration, email verification and login", function () {
  test("sign up, confirm the email, sign out and sign in again", async function ({ page }) {
    const email = uniqueEmail("e2e.customer");
    await signUpInBrowser(page, "Asha Verma", email, "e2e-password-1");
    await expect(page.locator("#verify-banner")).toBeVisible();

    const token = await latestToken(email, "verify_email", "verify");
    expect(token).toBeTruthy();
    await page.goto("/account.html?verify=" + token);
    await expect(page.locator("#page-notice")).toContainText("email address is confirmed");
    await expect(page.locator("#verify-banner")).toBeHidden();
    await expect(page).toHaveURL(/account\.html$/);

    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
    await page.locator("#auth-form").getByLabel("Email").fill(email);
    await page.locator("#auth-form").getByLabel("Password").fill("wrong-password-1");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.locator("#auth-error")).toContainText("Email or password is incorrect");
    await page.locator("#auth-form").getByLabel("Password").fill("e2e-password-1");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
  });

  test("forgot password resets the password from the emailed link", async function ({ page }) {
    const email = uniqueEmail("e2e.reset");
    await signUpInBrowser(page, "Reset User", email, "old-password-1");
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await page.getByRole("button", { name: "Forgot your password?" }).click();
    await page.locator("#auth-form").getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.locator("#page-notice")).toContainText("If an account exists");

    const token = await latestToken(email, "reset_password", "reset");
    await page.goto("/account.html?reset=" + token);
    await page.locator("#reset-form").getByLabel("New password").fill("new-password-1");
    await page.getByRole("button", { name: "Save new password" }).click();
    await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
    await expect(page.locator("#verify-banner")).toBeHidden();
  });
});

test.describe("2. browsing, search and product details", function () {
  test("lists products from the database, filters, searches and opens a product", async function ({ page }) {
    await page.goto("/shop.html");
    const cards = page.locator("article[data-category]");
    await expect(cards).toHaveCount(3);
    await expect(cards.first()).toContainText("₹160");

    await page.getByRole("button", { name: "Khand", exact: true }).click();
    await expect(page.locator("article[data-category]:visible")).toHaveCount(1);
    await page.getByRole("button", { name: "All", exact: true }).click();
    await page.getByRole("searchbox", { name: "Search products" }).fill("shakar");
    await expect(page.locator("article[data-category]:visible")).toHaveCount(1);
    await expect(page.locator("article[data-category]:visible")).toContainText("Pure Shakar Powder");

    await page.getByRole("link", { name: "Pure Shakar Powder" }).click();
    await expect(page).toHaveURL(/product\.html\?slug=pure-shakar-powder/);
    await expect(page.getByRole("heading", { name: "Pure Shakar Powder", level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "Add to Cart" }).click();
    await expect(page.locator("#cart-items")).toContainText("Pure Shakar Powder");
    await expect(page.locator(".cart-count").first()).toHaveText("1");
  });

  test("unknown products show a helpful message", async function ({ page }) {
    await page.goto("/product.html?slug=does-not-exist");
    await expect(page.locator("#product-missing")).toBeVisible();
  });
});

test.describe("3. cart, saved addresses and PIN serviceability", function () {
  test("changes quantities and removes items in the cart", async function ({ page }) {
    await addFirstProductToCart(page, "Desi Khand");
    await page.getByRole("button", { name: "Increase quantity" }).click();
    await expect(page.locator("#cart-total")).toHaveText("₹320");
    await page.getByRole("button", { name: "Decrease quantity" }).click();
    await expect(page.locator("#cart-total")).toHaveText("₹160");
    await page.getByRole("button", { name: "Remove Desi Khand" }).click();
    await expect(page.locator("#cart-empty")).toBeVisible();
  });

  test("manages saved addresses in the account", async function ({ page }) {
    await signUpInBrowser(page, "Address User", uniqueEmail("e2e.address"), "e2e-password-1");
    await page.getByRole("button", { name: "Add an address" }).click();
    const form = page.locator("#address-form");
    await form.getByLabel("Label (optional)").fill("Home");
    await form.getByLabel("Phone").fill("9876543210");
    await form.getByLabel("PIN code").fill("226001");
    await form.getByLabel("Address", { exact: true }).fill("12 MG Road");
    await form.getByLabel("City / district").fill("Lucknow");
    await form.getByLabel("State / UT").fill("Uttar Pradesh");
    await form.getByRole("button", { name: "Save address" }).click();
    const list = page.locator("#addresses-list");
    await expect(list).toContainText("Home (default)");
    await list.getByRole("button", { name: "Edit" }).click();
    await form.getByLabel("City / district").fill("Kanpur");
    await form.getByRole("button", { name: "Save address" }).click();
    await expect(list).toContainText("Kanpur");
    page.once("dialog", function (dialog) { dialog.accept(); });
    await list.getByRole("button", { name: "Delete" }).click();
    await expect(list).toContainText("No saved addresses yet.");
  });

  test("checks delivery and COD availability by PIN code at checkout", async function ({ page }) {
    await addFirstProductToCart(page, "Desi Khand");
    await page.getByRole("button", { name: "Checkout" }).click();
    const form = page.locator("#checkout-form");
    await form.locator("input[name=postalCode]").fill("744301");
    await expect(form).toContainText("cannot deliver to this PIN code");
    await form.locator("input[name=postalCode]").fill("110001");
    await expect(form).toContainText("not available for this PIN code");
    await expect(form.locator("input[value=cod]")).toBeDisabled();
    await form.locator("input[name=postalCode]").fill("226001");
    await expect(form).toContainText("We deliver to this PIN code");
    await expect(form.locator("input[value=cod]")).toBeEnabled();
  });
});

test.describe("4. retail checkout with cash on delivery", function () {
  test("a signed-in customer pays on delivery using a saved address", async function ({ page }) {
    const email = uniqueEmail("e2e.cod");
    await signUpInBrowser(page, "Cod Customer", email, "e2e-password-1");
    await page.getByRole("button", { name: "Add an address" }).click();
    const form = page.locator("#address-form");
    await form.getByLabel("Phone").fill("9876543210");
    await form.getByLabel("PIN code").fill("226001");
    await form.getByLabel("Address", { exact: true }).fill("5 Hazratganj");
    await form.getByLabel("City / district").fill("Lucknow");
    await form.getByLabel("State / UT").fill("Uttar Pradesh");
    await form.getByRole("button", { name: "Save address" }).click();
    await expect(page.locator("#addresses-list")).toContainText("5 Hazratganj");

    await addFirstProductToCart(page, "Classic Gud Blocks");
    await page.getByRole("button", { name: "Checkout" }).click();
    const checkout = page.locator("#checkout-form");
    await expect(checkout.locator("textarea[name=address]")).toHaveValue("5 Hazratganj");
    await expect(checkout.locator("input[name=email]")).toHaveValue(email);
    await expect(page.locator("#checkout-total")).toHaveText("₹210");
    await checkout.getByLabel("Cash on delivery").check();
    await expect(page.locator("#checkout-total")).toHaveText("₹240");
    await page.getByRole("button", { name: "Place order" }).click();

    await expect(page).toHaveURL(/order\.html\?number=UPM\d{6}/);
    await expect(page.locator("#order-status")).toHaveText("Confirmed");
    await expect(page.locator("#order-note")).toContainText("Please pay ₹240 in cash");
    await expect(page.locator("#order-items")).toContainText("1 × Classic Gud Blocks (1kg)");

    await page.goto("/account.html");
    await expect(page.locator("#orders-list")).toContainText("confirmed");
    const rows = await sql("SELECT status, payment_status, total_paise::int AS total_paise FROM orders WHERE email = $1", [email]);
    expect(rows).toEqual([{ status: "confirmed", payment_status: "cod_pending", total_paise: 24000 }]);
  });
});

test.describe("5. Razorpay checkout (MOCK gateway)", function () {
  test("a guest pays online and sees the confirmed order", async function ({ page }) {
    await mockRazorpayCheckout(page, "pay");
    const email = uniqueEmail("e2e.online");
    await addFirstProductToCart(page, "Desi Khand");
    await page.getByRole("button", { name: "Checkout" }).click();
    await addressForm(page, { email: email });
    await page.getByRole("button", { name: "Place order" }).click();
    await expect(page).toHaveURL(/order\.html\?number=UPM\d{6}&token=/);
    await expect(page.locator("#order-status")).toHaveText("Confirmed");
    const rows = await sql("SELECT o.status, o.payment_status, p.status AS payment FROM orders o JOIN payments p ON p.order_id = o.id WHERE o.email = $1", [email]);
    expect(rows).toEqual([{ status: "confirmed", payment_status: "paid", payment: "captured" }]);
  });

  test("closing the payment window keeps the order payable from the order page", async function ({ page }) {
    await mockRazorpayCheckout(page, "dismiss");
    const email = uniqueEmail("e2e.retry");
    await addFirstProductToCart(page, "Desi Khand");
    await page.getByRole("button", { name: "Checkout" }).click();
    await addressForm(page, { email: email });
    await page.getByRole("button", { name: "Place order" }).click();
    await expect(page).toHaveURL(/order\.html/);
    await expect(page.locator("#order-status")).toHaveText("Awaiting payment");

    await mockRazorpayCheckout(page, "pay");
    await page.reload();
    await page.getByRole("button", { name: /Pay ₹/ }).click();
    await expect(page.locator("#order-status")).toHaveText("Confirmed");
  });

  test("a customer can cancel an unpaid order and the stock comes back", async function ({ page }) {
    await mockRazorpayCheckout(page, "dismiss");
    const before = (await sql("SELECT reserved FROM inventory i JOIN product_variants v ON v.id = i.variant_id WHERE v.sku = 'KHAND-1KG'"))[0].reserved;
    await addFirstProductToCart(page, "Desi Khand");
    await page.getByRole("button", { name: "Checkout" }).click();
    await addressForm(page, { email: uniqueEmail("e2e.cancel") });
    await page.getByRole("button", { name: "Place order" }).click();
    await expect(page.locator("#order-status")).toHaveText("Awaiting payment");
    page.once("dialog", function (dialog) { dialog.accept(); });
    await page.getByRole("button", { name: "Cancel order" }).click();
    await expect(page.locator("#order-status")).toHaveText("Cancelled");
    const after = (await sql("SELECT reserved FROM inventory i JOIN product_variants v ON v.id = i.variant_id WHERE v.sku = 'KHAND-1KG'"))[0].reserved;
    expect(after).toBe(before);
  });
});
