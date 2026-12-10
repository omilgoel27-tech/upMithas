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
