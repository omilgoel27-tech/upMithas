"use strict";
const { RequestError } = require("./errors");
const { isPlainObject, requireText } = require("./validation");

// Temporary in-code catalogue. Phase 1 moves products, variants and stock to
// the database. The "" size exists because index.html cards have no size picker.
const products = [
  { name: "Classic Gud Blocks", category: "gud", prices: { "1kg": 160, "": 160 } },
  { name: "Pure Shakar Powder", category: "shakar", prices: { "1kg": 160, "": 160 } },
  { name: "Desi Khand", category: "khand", prices: { "1kg": 160, "": 160 } },
];

const productPrices = new Map();
products.forEach(function (product) {
  Object.keys(product.prices).forEach(function (size) {
    productPrices.set(product.name + "\u0000" + size, product.prices[size]);
  });
});

function listProducts() {
  return products.map(function (product) {
    return {
      name: product.name,
      category: product.category,
      variants: Object.keys(product.prices).map(function (size) {
        return { size: size, price: product.prices[size] };
      }),
    };
  });
}

// Prices a cart using server-side prices only; client-sent prices are ignored.
function priceCart(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
    throw new RequestError("Your cart is empty or invalid.");
  }

  const normalizedItems = items.map(function (item) {
    if (!isPlainObject(item)) {
      throw new RequestError("Your cart contains an invalid product.");
    }
    const name = requireText(item.name, "product", 100);
    const size = typeof item.size === "string" ? item.size : "";
    const qty = Number(item.qty);
    const unitPrice = productPrices.get(name + "\u0000" + size);
    if (unitPrice === undefined || !Number.isInteger(qty) || qty < 1 || qty > 99) {
      throw new RequestError("Your cart contains an unavailable product or quantity.");
    }
    return { name: name, size: size, qty: qty, unitPrice: unitPrice };
  });

  const amountPaise = normalizedItems.reduce(function (total, item) {
    return total + item.unitPrice * item.qty * 100;
  }, 0);
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    throw new RequestError("The order total is invalid.");
  }
  return { items: normalizedItems, amountPaise: amountPaise };
}

module.exports = { listProducts, priceCart };
