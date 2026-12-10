"use strict";
const { RequestError } = require("./errors");

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phonePattern = /^\+?[0-9 ()-]{10,16}$/;
// Indian PIN codes never start with 0.
const postalCodePattern = /^[1-9][0-9]{5}$/;
// GSTIN format: state code, PAN, entity number, "Z", check character.
const gstinPattern = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requireObject(value, message) {
  if (!isPlainObject(value)) throw new RequestError(message);
  return value;
}

function requireText(value, label, maxLength) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw new RequestError("Please provide a valid " + label + ".");
  }
  return value.trim();
}

function optionalText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeEmail(email) {
  if (typeof email !== "string") throw new RequestError("Please provide a valid email address.");
  const normalized = email.trim().toLowerCase();
  if (normalized.length > 254 || !emailPattern.test(normalized)) {
    throw new RequestError("Please provide a valid email address.");
  }
  return normalized;
}

function validateAddress(address) {
  if (!isPlainObject(address)) {
    throw new RequestError("Please provide complete billing and delivery details.");
  }

  const normalized = {
    name: requireText(address.name, "name", 100),
    email: requireText(address.email, "email", 254).toLowerCase(),
    phone: requireText(address.phone, "phone number", 20),
    address: requireText(address.address, "street address", 250),
    city: requireText(address.city, "city", 100),
    state: requireText(address.state, "state", 100),
    postalCode: requireText(address.postalCode, "PIN code", 6),
  };

  if (!emailPattern.test(normalized.email)) {
    throw new RequestError("Please provide a valid email address.");
  }
  const phoneDigits = normalized.phone.replace(/\D/g, "");
  if (!phonePattern.test(normalized.phone) || phoneDigits.length < 10 || phoneDigits.length > 15) {
    throw new RequestError("Please provide a valid phone number.");
  }
  if (!postalCodePattern.test(normalized.postalCode)) {
    throw new RequestError("Please provide a valid 6-digit PIN code.");
  }
  return normalized;
}

module.exports = {
  emailPattern,
  phonePattern,
  postalCodePattern,
  gstinPattern,
  isPlainObject,
  requireObject,
  requireText,
  optionalText,
  normalizeEmail,
  validateAddress,
};
