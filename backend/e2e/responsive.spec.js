"use strict";
// Layout checks on desktop and a mobile phone (Pixel 7): no sideways
// scrolling, no JavaScript errors, mobile menu, cart drawer and checkout usable.
const { test, expect } = require("@playwright/test");

const pages = ["/", "/shop.html", "/product.html?slug=desi-khand", "/wholesale.html", "/heritage.html", "/account.html", "/policy.html?page=contact", "/order.html?number=UPM999999"];

for (const path of pages) {
  test("layout and errors: " + path, async function ({ page }, testInfo) {
    const errors = [];
    page.on("pageerror", function (error) { errors.push(error.message); });
    page.on("console", function (message) {
      if (message.type() === "error" && !/Content Security Policy|Report Only/i.test(message.text())) errors.push(message.text());
    });
    const failed = [];
    page.on("response", function (response) {
      if (response.url().startsWith("http://127.0.0.1") && response.status() >= 500) failed.push(response.status() + " " + response.url());
    });
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(function () {
      return document.documentElement.scrollWidth - document.documentElement.clientWidth;
    });
    expect(overflow, "page scrolls sideways by " + overflow + "px").toBeLessThanOrEqual(1);
    // 404 on the unknown order page is expected; any other error is not.
    expect(errors.filter(function (e) { return !/404/.test(e); })).toEqual([]);
    expect(failed).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath("page.png"), fullPage: false });
  });
}

test("cart drawer and checkout are usable on this screen", async function ({ page }, testInfo) {
  await page.goto("/shop.html");
  const mobile = (page.viewportSize() || { width: 1280 }).width < 768;
  if (mobile) {
    await page.locator("#mobile-menu-btn").click();
    await expect(page.locator("#mobile-menu")).toBeVisible();
    await page.locator("#mobile-menu-btn").click();
  }
  await page.locator("article[data-category]", { hasText: "Desi Khand" }).getByRole("button", { name: "Add to Cart" }).click();
  const drawer = page.locator("#cart-drawer");
  await expect(drawer).toBeInViewport();
  await page.getByRole("button", { name: "Checkout" }).click();
  const placeOrder = page.getByRole("button", { name: "Place order" });
  await placeOrder.scrollIntoViewIfNeeded();
  await expect(placeOrder).toBeInViewport();
  const box = await drawer.boundingBox();
  const viewport = page.viewportSize();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
  await page.screenshot({ path: testInfo.outputPath("checkout.png") });
});

test("admin panel tables scroll inside their cards", async function ({ page, request }, testInfo) {
  const email = "e2e.responsive.admin." + Date.now() + "@example.com";
  await request.post("/api/auth/signup", { data: { name: "Layout Admin", email: email, password: "e2e-password-1" } });
  const { sql } = require("./support");
  await sql("UPDATE users SET role = 'admin', email_verified_at = now() WHERE email = $1", [email]);
  await page.request.post("/api/auth/login", { data: { email: email, password: "e2e-password-1" } });
  for (const tab of ["dashboard", "orders", "products", "enquiries", "customers", "settings"]) {
    await page.goto("/admin.html#" + tab);
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(function () { return document.documentElement.scrollWidth - document.documentElement.clientWidth; });
    expect(overflow, tab + " scrolls sideways by " + overflow + "px").toBeLessThanOrEqual(1);
  }
  await page.goto("/admin.html#orders");
  await expect(page.getByRole("heading", { name: "Orders", level: 2 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Enquiries" })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("admin-orders.png") });
});
