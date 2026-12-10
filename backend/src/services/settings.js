"use strict";
const { RequestError } = require("../errors");

// Business settings with safe defaults. Defaults are deliberately empty or
// disabled: business facts (GSTIN, FSSAI, bank details, contact information,
// fees, policies) must be entered by the owner and are never invented.
const defaults = Object.freeze({
  business: {
    tradeName: "UP Mithas",
    legalName: "",
    gstin: "",
    fssaiLicence: "",
    registeredAddress: "",
    supportEmail: "",
    supportPhone: "",
    supportHours: "",
  },
  checkout: {
    // Retail prices are shown and charged inclusive of GST (to be confirmed).
    pricesIncludeGst: true,
    shippingFeePaise: 0,
    freeShippingThresholdPaise: 0,
    codEnabled: false,
    codFeePaise: 0,
    codMinOrderPaise: 0,
    codMaxOrderPaise: 0,
    paymentWindowMinutes: 30,
  },
  bankTransfer: {
    accountName: "",
    accountNumber: "",
    ifsc: "",
    bankName: "",
    branch: "",
    upiId: "",
    paymentWindowDays: 7,
  },
  wholesale: {
    quoteValidityDays: 14,
    defaultTerms: "",
  },
  shipping: {
    pickupPostalCode: "",
    packageLengthCm: 0,
    packageBreadthCm: 0,
    packageHeightCm: 0,
    packagingWeightGrams: 0,
  },
  notifications: {
    adminEmail: "",
  },
  // Policy texts shown on the website. Written or approved by the owner.
  policies: {
    privacy: "",
    terms: "",
    shipping: "",
    refunds: "",
  },
});

// Allowed value types per key, used to validate admin updates.
function typeOf(value) {
  return Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
}

function merge(key, stored) {
  return Object.assign({}, defaults[key], stored || {});
}

function createSettings(db) {
  async function get(key, executor) {
    if (!defaults[key]) throw new Error("Unknown settings key " + key);
    const row = await (executor || db).one("SELECT value FROM settings WHERE key = $1", [key]);
    return merge(key, row && row.value);
  }

  async function getAll(executor) {
    const rows = await (executor || db).many("SELECT key, value FROM settings");
    const stored = new Map(rows.map(function (row) { return [row.key, row.value]; }));
    const result = {};
    Object.keys(defaults).forEach(function (key) { result[key] = merge(key, stored.get(key)); });
    return result;
  }

  // Validates field names and types against the defaults, then saves.
  async function update(key, changes, actorUserId, executor) {
    if (!defaults[key]) throw new RequestError("Unknown settings group.", 404);
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) throw new RequestError("Invalid settings.");
    const current = await get(key, executor);
    Object.keys(changes).forEach(function (field) {
      if (!(field in defaults[key])) throw new RequestError("Unknown setting: " + key + "." + field);
      const expected = typeOf(defaults[key][field]);
      const value = changes[field];
      if (typeOf(value) !== expected) throw new RequestError(key + "." + field + " must be a " + expected + ".");
      if (expected === "number" && (!Number.isInteger(value) || value < 0)) {
        throw new RequestError(key + "." + field + " must be a whole number of 0 or more.");
      }
      if (expected === "string" && value.length > (key === "policies" ? 50000 : 2000)) throw new RequestError(key + "." + field + " is too long.");
      current[field] = expected === "string" ? value.trim() : value;
    });
    await (executor || db).query(
      `INSERT INTO settings (key, value, updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [key, current, actorUserId || null]
    );
    return current;
  }

  return { get, getAll, update };
}

// Business details still needed before launch (empty required settings).
function missingBusinessDetails(all) {
  const required = [
    ["business", "legalName"], ["business", "gstin"], ["business", "fssaiLicence"], ["business", "registeredAddress"],
    ["business", "supportEmail"], ["business", "supportPhone"], ["shipping", "pickupPostalCode"],
    ["policies", "privacy"], ["policies", "terms"], ["policies", "shipping"], ["policies", "refunds"],
  ];
  return required.filter(function (pair) { return !all[pair[0]][pair[1]]; }).map(function (pair) { return pair.join("."); });
}

module.exports = { createSettings, defaults, missingBusinessDetails };
