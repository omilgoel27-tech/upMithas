"use strict";
const { RequestError } = require("../errors");
const { isPlainObject, requireText, optionalText, phonePattern, postalCodePattern } = require("../validation");

const MAX_ADDRESSES = 20;

function toAddress(row) {
  return {
    id: row.id,
    label: row.label,
    name: row.name,
    phone: row.phone,
    line1: row.line1,
    line2: row.line2,
    city: row.city,
    state: row.state,
    postalCode: row.postal_code,
    isDefault: row.is_default,
  };
}

function validateSavedAddress(body) {
  if (!isPlainObject(body)) throw new RequestError("Please provide a valid address.");
  const address = {
    label: optionalText(body.label).slice(0, 50),
    name: requireText(body.name, "name", 100),
    phone: requireText(body.phone, "phone number", 20),
    line1: requireText(body.line1, "street address", 250),
    line2: optionalText(body.line2).slice(0, 250),
    city: requireText(body.city, "city", 100),
    state: requireText(body.state, "state", 100),
    postalCode: requireText(body.postalCode, "PIN code", 6),
    isDefault: body.isDefault === true,
  };
  const digits = address.phone.replace(/\D/g, "");
  if (!phonePattern.test(address.phone) || digits.length < 10 || digits.length > 15) {
    throw new RequestError("Please provide a valid phone number.");
  }
  if (!postalCodePattern.test(address.postalCode)) throw new RequestError("Please provide a valid 6-digit PIN code.");
  return address;
}

async function list(executor, userId) {
  const rows = await executor.many("SELECT * FROM addresses WHERE user_id = $1 ORDER BY is_default DESC, id", [userId]);
  return rows.map(toAddress);
}

async function defaultAddress(executor, userId) {
  const row = await executor.one("SELECT * FROM addresses WHERE user_id = $1 ORDER BY is_default DESC, id LIMIT 1", [userId]);
  return row ? toAddress(row) : null;
}

async function create(tx, userId, address) {
  const count = (await tx.one("SELECT count(*)::int AS n FROM addresses WHERE user_id = $1", [userId])).n;
  if (count >= MAX_ADDRESSES) throw new RequestError("You can save up to " + MAX_ADDRESSES + " addresses.");
  const makeDefault = address.isDefault || count === 0;
  if (makeDefault) await tx.query("UPDATE addresses SET is_default = false WHERE user_id = $1 AND is_default", [userId]);
  const row = await tx.one(
    `INSERT INTO addresses (user_id, label, name, phone, line1, line2, city, state, postal_code, is_default)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
    [userId, address.label, address.name, address.phone, address.line1, address.line2, address.city, address.state, address.postalCode, makeDefault]
  );
  return toAddress(row);
}

async function update(tx, userId, addressId, address) {
  if (address.isDefault) await tx.query("UPDATE addresses SET is_default = false WHERE user_id = $1 AND is_default AND id <> $2", [userId, addressId]);
  const row = await tx.one(
    `UPDATE addresses SET label = $3, name = $4, phone = $5, line1 = $6, line2 = $7, city = $8, state = $9, postal_code = $10,
            is_default = is_default OR $11
     WHERE id = $1 AND user_id = $2 RETURNING *`,
    [addressId, userId, address.label, address.name, address.phone, address.line1, address.line2, address.city, address.state, address.postalCode, address.isDefault]
  );
  if (!row) throw new RequestError("Address not found.", 404);
  return toAddress(row);
}

async function remove(tx, userId, addressId) {
  const row = await tx.one("DELETE FROM addresses WHERE id = $1 AND user_id = $2 RETURNING is_default", [addressId, userId]);
  if (!row) throw new RequestError("Address not found.", 404);
  if (row.is_default) {
    await tx.query(
      `UPDATE addresses SET is_default = true WHERE id = (SELECT id FROM addresses WHERE user_id = $1 ORDER BY id LIMIT 1)`,
      [userId]
    );
  }
}

// Older account page: one address saved together with the profile.
async function saveDefaultFromProfile(tx, user, body) {
  const address = validateSavedAddress({
    name: user.name,
    phone: optionalText(body.phone) || user.phone,
    line1: body.address,
    city: body.city,
    state: body.state,
    postalCode: body.postalCode,
    isDefault: true,
  });
  const existing = await tx.one("SELECT id FROM addresses WHERE user_id = $1 AND is_default", [user.id]);
  if (existing) return update(tx, user.id, existing.id, address);
  return create(tx, user.id, address);
}

module.exports = { list, defaultAddress, create, update, remove, validateSavedAddress, saveDefaultFromProfile, toAddress };
