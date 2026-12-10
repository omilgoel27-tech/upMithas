"use strict";
// Frontend behaviour of main.js, run against the real HTML pages in jsdom.
// External scripts (Tailwind, Razorpay) are not loaded.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const frontendDir = path.join(__dirname, "..", "..", "frontend");
const mainJs = fs.readFileSync(path.join(frontendDir, "main.js"), "utf8");

// Loads a page without its <script> tags, then runs main.js with the given
// localStorage cart and fetch implementation.
function loadPage(page, options) {
  const html = fs.readFileSync(path.join(frontendDir, page), "utf8").replace(/<script[\s\S]*?<\/script>/gi, "");
  const dom = new JSDOM(html, { url: "http://localhost/" + page, runScripts: "outside-only" });
  const window = dom.window;
  window.localStorage.clear(); // jsdom shares storage between page loads
  if (options.cart) window.localStorage.setItem("upmithas_cart", JSON.stringify(options.cart));
  window.fetch = options.fetch || function () { return Promise.resolve(jsonResponse(200, { products: [] })); };
  window.__xss = 0;
  window.eval(mainJs);
  window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  return window;
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status: status, json: function () { return Promise.resolve(body); } };
}

function settle() {
  return new Promise(function (resolve) { setTimeout(resolve, 20); });
}

describe("cart drawer", function () {
  it("renders cart items as text, never as HTML", function () {
    const window = loadPage("shop.html", {
      cart: [{
        name: '<img src=x onerror="window.__xss++">Evil',
        price: 160,
        size: "<b>1kg</b>",
        image: 'x" onerror="window.__xss++',
        qty: 2,
      }],
    });
    const items = window.document.getElementById("cart-items");
    assert.equal(items.querySelectorAll("img").length, 0, "no injected or unsafe image elements");
    assert.equal(items.querySelectorAll("b").length, 0);
    assert.match(items.textContent, /<img src=x onerror="window.__xss\+\+">Evil/);
    assert.match(items.textContent, /₹320/);
    assert.equal(window.__xss, 0);
  });

  it("still shows product images and working quantity buttons", function () {
    const window = loadPage("shop.html", {
      cart: [{ name: "Desi Khand", price: 160, size: "1kg", image: "images/khand.png", qty: 1 }],
    });
    const document = window.document;
    const img = document.querySelector("#cart-items img");
    assert.equal(img.getAttribute("src"), "images/khand.png");
    assert.equal(img.alt, "Desi Khand");
    assert.equal(document.getElementById("cart-total").textContent, "₹160");

    document.querySelector("#cart-items [data-inc]").click();
    assert.equal(JSON.parse(window.localStorage.getItem("upmithas_cart"))[0].qty, 2);
    assert.equal(document.getElementById("cart-total").textContent, "₹320");

    document.querySelector("#cart-items [data-remove]").click();
    assert.deepEqual(JSON.parse(window.localStorage.getItem("upmithas_cart")), []);
    assert.equal(document.querySelectorAll("#cart-items > div").length, 0);
  });

  it("adds a product from the shop page with its selected size", function () {
    const window = loadPage("shop.html", {});
    window.document.querySelector('[data-name="Desi Khand"] [data-add-to-cart]').click();
    const cart = JSON.parse(window.localStorage.getItem("upmithas_cart"));
    assert.deepEqual(cart, [{ name: "Desi Khand", price: 160, size: "1kg", image: "images/khand.png", qty: 1 }]);
  });
});

describe("wholesale form", function () {
  function fillForm(document) {
    document.getElementById("name").value = "Priya";
    document.getElementById("company").value = "Sweet Co";
    document.getElementById("email").value = "priya@example.com";
    document.getElementById("requirement").value = "50-100";
  }

  function submit(window) {
    window.document.getElementById("wholesale-form").dispatchEvent(new window.Event("submit", { cancelable: true }));
  }

  it("shows success only when the server accepts the enquiry", async function () {
    let sent;
    const window = loadPage("wholesale.html", {
      fetch: function (url, options) {
        if (url === "/api/wholesale") {
          sent = JSON.parse(options.body);
          return Promise.resolve(jsonResponse(201, { success: true, leadId: 1 }));
        }
        return Promise.resolve(jsonResponse(200, {}));
      },
    });
    fillForm(window.document);
    submit(window);
    await settle();
    assert.equal(sent.company, "Sweet Co");
    assert.equal(window.document.getElementById("form-success").classList.contains("hidden"), false);
    assert.equal(window.document.getElementById("wholesale-form").classList.contains("hidden"), true);
  });

  it("shows the server's error and keeps the form when the enquiry is rejected", async function () {
    const window = loadPage("wholesale.html", {
      fetch: function (url) {
        if (url === "/api/wholesale") {
          return Promise.resolve(jsonResponse(429, { error: "Too many attempts. Please wait a few minutes and try again." }));
        }
        return Promise.resolve(jsonResponse(200, {}));
      },
    });
    const document = window.document;
    fillForm(document);
    submit(window);
    await settle();
    assert.equal(document.getElementById("form-success").classList.contains("hidden"), true);
    assert.equal(document.getElementById("wholesale-form").classList.contains("hidden"), false);
    assert.equal(document.getElementById("company").value, "Sweet Co", "input is kept so the user can retry");
    assert.equal(document.getElementById("toast").textContent, "Too many attempts. Please wait a few minutes and try again.");
    assert.equal(document.querySelector("#wholesale-form button[type='submit']").disabled, false);
  });

  it("reports a network failure", async function () {
    const window = loadPage("wholesale.html", {
      fetch: function (url) {
        if (url === "/api/wholesale") return Promise.reject(new TypeError("Failed to fetch"));
        return Promise.resolve(jsonResponse(200, {}));
      },
    });
    fillForm(window.document);
    submit(window);
    await settle();
    assert.equal(window.document.getElementById("toast").textContent, "Could not reach the server. Please try again.");
    assert.equal(window.document.getElementById("form-success").classList.contains("hidden"), true);
  });
});

// ---- Pages and checkout added for production (catalogue from the API). ----
const catalogue = { products: [
  { slug: "desi-khand", name: "Desi Khand", category: "khand", categoryName: "Khand", shortDescription: "", images: [{ url: "images/khand.png", alt: "Khand" }],
    variants: [{ sku: "KHAND-500G", size: "500g", price: 90, inStock: false }, { sku: "KHAND-1KG", size: "1kg", price: 160, inStock: true }] },
  { slug: "x", name: "<img src=x onerror=window.__xss++>", category: "gud", categoryName: "Gud", shortDescription: "", images: [{ url: "javascript:alert(1)" }],
    variants: [{ sku: "GUD-1KG", size: "1kg", price: 150, inStock: true }] },
] };

function routedFetch(routes, log) {
  return function (url, options) {
    if (log) log.push([url, options && options.body ? JSON.parse(options.body) : null]);
    const key = Object.keys(routes).find(function (k) { return url === k || url.startsWith(k + "?"); });
    if (!key) return Promise.resolve(jsonResponse(404, { error: "Not found." }));
    const value = typeof routes[key] === "function" ? routes[key](url, options) : routes[key];
    return Promise.resolve(jsonResponse(value.status || 200, value.body || value));
  };
}

function loadScriptPage(page, script, options) {
  const html = fs.readFileSync(path.join(frontendDir, page), "utf8").replace(/<script[\s\S]*?<\/script>/gi, "");
  const dom = new JSDOM(html, { url: "http://localhost/" + page + (options.search || ""), runScripts: "outside-only" });
  const window = dom.window;
  window.localStorage.clear();
  window.fetch = options.fetch;
  window.__xss = 0;
  window.confirm = function () { return true; };
  window.eval(mainJs);
  if (script) window.eval(fs.readFileSync(path.join(frontendDir, script), "utf8"));
  window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  return window;
}

describe("shop page with the live catalogue", function () {
  it("renders API products safely, prefers in-stock sizes and adds by SKU", async function () {
    const window = loadPage("shop.html", { fetch: routedFetch({ "/api/products": catalogue }) });
    await settle();
    const cards = window.document.querySelectorAll("article[data-category]");
    assert.equal(cards.length, 2);
    assert.equal(window.__xss, 0);
    assert.equal(cards[1].querySelectorAll("img").length, 0, "unsafe image URLs are not rendered");
    const khand = cards[0];
    assert.equal(khand.querySelector("[data-price-display]").textContent, "₹160", "first in-stock size selected");
    khand.querySelector("[data-size='500g']").click();
    assert.equal(khand.querySelector("[data-add-to-cart]").disabled, true, "out-of-stock size cannot be added");
    khand.querySelector("[data-size='1kg']").click();
    khand.querySelector("[data-add-to-cart]").click();
    const cart = JSON.parse(window.localStorage.getItem("upmithas_cart"));
    assert.deepEqual(cart.map(function (i) { return [i.sku, i.qty, i.price]; }), [["KHAND-1KG", 1, 160]]);
  });

  it("filters by search text", async function () {
    const window = loadPage("shop.html", { fetch: routedFetch({ "/api/products": catalogue }) });
    await settle();
    const search = window.document.querySelector("input[type=search]");
    search.value = "khand";
    search.dispatchEvent(new window.Event("input"));
    const visible = Array.from(window.document.querySelectorAll("article[data-category]")).filter(function (c) { return !c.classList.contains("hidden"); });
    assert.equal(visible.length, 1);
  });

  it("refreshes stale cart prices from the catalogue", async function () {
    const window = loadPage("shop.html", { cart: [{ sku: "KHAND-1KG", name: "Desi Khand", price: 1, size: "1kg", qty: 2 }], fetch: routedFetch({ "/api/products": catalogue }) });
    await settle();
    assert.equal(JSON.parse(window.localStorage.getItem("upmithas_cart"))[0].price, 160);
    assert.equal(window.document.getElementById("cart-total").textContent, "₹320");
  });
});

describe("checkout", function () {
  const quote = { currency: "INR", items: [], subtotal: 16000, shipping: 5000, tax: 0, pricesIncludeGst: true, total: 21000, onlinePaymentAvailable: true,
    cod: { available: true, fee: 3000, reason: "" }, delivery: { checked: true, serviceable: true, estimatedDays: 4 } };

  function fillAddress(document) {
    const form = document.getElementById("checkout-form");
    form.elements.name.value = "Asha";
    form.elements.email.value = "asha@example.com";
    form.elements.phone.value = "9876543210";
    form.elements.address.value = "1 Road";
    form.elements.city.value = "Lucknow";
    form.elements.state.appendChild(new form.ownerDocument.defaultView.Option("Uttar Pradesh", "Uttar Pradesh"));
    form.elements.state.value = "Uttar Pradesh";
    form.elements.postalCode.value = "226001";
    return form;
  }

  it("shows payment choices and totals, and places a COD order", async function () {
    const log = [];
    const window = loadPage("shop.html", {
      cart: [{ sku: "KHAND-1KG", name: "Desi Khand", price: 160, size: "1kg", qty: 1 }],
      fetch: routedFetch({
        "/api/products": catalogue, "/api/auth/me": { user: null }, "/api/orders/quote": quote,
        "/api/orders/create": { status: 201, body: { orderNumber: "UPM000007", accessToken: "t".repeat(32), paymentMethod: "cod", status: "confirmed", amount: 24000 } },
      }, log),
    });
    await settle();
    const document = window.document;
    document.getElementById("checkout-btn").click();
    await settle();
    assert.equal(document.getElementById("checkout-total").textContent, "₹210");
    const cod = document.querySelector("input[name=paymentMethod][value=cod]");
    cod.checked = true;
    cod.dispatchEvent(new window.Event("change", { bubbles: true }));
    assert.equal(document.getElementById("checkout-total").textContent, "₹240", "COD fee added");
    assert.match(document.getElementById("checkout-form").textContent, /usually within 4 days/);

    const form = fillAddress(document);
    form.dispatchEvent(new window.Event("submit", { cancelable: true }));
    await settle();
    const created = log.find(function (entry) { return entry[0] === "/api/orders/create"; })[1];
    assert.equal(created.paymentMethod, "cod");
    assert.deepEqual(created.items, [{ sku: "KHAND-1KG", qty: 1 }], "no client prices sent");
    assert.deepEqual(JSON.parse(window.localStorage.getItem("upmithas_cart")), [], "cart emptied");
  });

  it("disables cash on delivery with the reason when it is not available", async function () {
    const window = loadPage("shop.html", {
      cart: [{ sku: "KHAND-1KG", name: "Desi Khand", price: 160, size: "1kg", qty: 1 }],
      fetch: routedFetch({ "/api/products": catalogue, "/api/auth/me": { user: null }, "/api/orders/quote": Object.assign({}, quote, { cod: { available: false, fee: 0, reason: "Cash on delivery is not available at the moment." } }) }),
    });
    await settle();
    window.document.getElementById("checkout-btn").click();
    await settle();
    const cod = window.document.querySelector("input[name=paymentMethod][value=cod]");
    assert.equal(cod.disabled, true);
    assert.match(window.document.getElementById("checkout-form").textContent, /not available at the moment/);
  });
});

describe("order, policy and admin pages", function () {
  it("shows an order with its items and lets the customer report a bank transfer", async function () {
    const log = [];
    const order = { orderNumber: "UPM000009", status: "pending_payment", paymentMethod: "bank_transfer", paymentStatus: "pending", total: 2550000, subtotal: 2400000, shipping: 150000, codFee: 0,
      items: [{ name: "Classic Gud Blocks", size: "1kg", qty: 200, lineTotal: 2400000 }], shippingAddress: { name: "B", address: "1 Road", city: "Lucknow", state: "UP", postalCode: "226001", phone: "9" },
      shipments: [], paymentDueBy: new Date().toISOString() };
    const window = loadScriptPage("order.html", "order.js", {
      search: "?number=UPM000009&token=abc",
      fetch: routedFetch({ "/api/orders/UPM000009": { order: order }, "/api/orders/UPM000009/bank-transfer": { success: true, message: "Thank you." } }, log),
    });
    await settle();
    const document = window.document;
    assert.equal(document.getElementById("order-number").textContent, "Order UPM000009");
    assert.match(document.getElementById("order-note").textContent, /₹25,500/);
    assert.match(document.getElementById("order-items").textContent, /200 × Classic Gud Blocks/);
    const form = document.getElementById("bank-transfer-form");
    assert.equal(form.classList.contains("hidden"), false);
    form.elements.reference.value = "UTR1234567";
    form.dispatchEvent(new window.Event("submit", { cancelable: true }));
    await settle();
    const sent = log.find(function (e) { return e[0] === "/api/orders/UPM000009/bank-transfer"; })[1];
    assert.deepEqual(sent, { token: "abc", reference: "UTR1234567" });
  });

  it("shows a not-yet-published notice instead of inventing policy text", async function () {
    const window = loadScriptPage("policy.html", "policy.js", { search: "?page=refunds", fetch: routedFetch({ "/api/site-info": { business: { tradeName: "UP Mithas" }, policies: { refunds: "" } } }) });
    await settle();
    assert.equal(window.document.getElementById("policy-title").textContent, "Cancellations & refunds");
    assert.match(window.document.getElementById("policy-body").textContent, /has not been published yet/);
  });

  it("renders owner policy text as plain text", async function () {
    const window = loadScriptPage("policy.html", "policy.js", { search: "?page=privacy", fetch: routedFetch({ "/api/site-info": { business: { gstin: "09AAACA1234A1Z5" }, policies: { privacy: "First <b>para</b>.\n\nSecond para." } } }) });
    await settle();
    const body = window.document.getElementById("policy-body");
    assert.equal(body.querySelectorAll("p").length, 2);
    assert.equal(body.querySelectorAll("b").length, 0);
    assert.match(window.document.getElementById("business-details").textContent, /GSTIN: 09AAACA1234A1Z5/);
  });

  it("does not show the admin panel to customers", async function () {
    const window = loadScriptPage("admin.html", "admin.js", { fetch: routedFetch({ "/api/auth/me": { user: { role: "customer", email: "c@example.com" } } }) });
    await settle();
    assert.match(window.document.getElementById("admin-view").textContent, /for UP Mithas staff/);
    assert.equal(window.document.querySelectorAll("#admin-tabs a").length, 0);
  });

  it("hides admin-only tabs from staff", async function () {
    const window = loadScriptPage("admin.html", "admin.js", { fetch: routedFetch({
      "/api/auth/me": { user: { id: 2, role: "staff", email: "s@example.com" } },
      "/api/admin/dashboard": { counts: { attention: 1, to_pack: 2, to_ship: 0, awaiting_payment: 0, transfers_to_verify: 0, new_enquiries: 3, low_stock: 0, failed_emails: 0 },
        missingBusinessDetails: ["business.gstin"], integrations: { razorpay: "test", razorpayWebhooks: "configured", email: "log", shipping: "mock" } },
    }) });
    await settle();
    const tabs = Array.from(window.document.querySelectorAll("#admin-tabs a")).map(function (a) { return a.textContent; });
    assert.ok(!tabs.includes("Settings"));
    assert.match(window.document.getElementById("admin-view").textContent, /Business details still missing: business.gstin/);
  });
});
