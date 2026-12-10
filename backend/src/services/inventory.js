"use strict";
const { RequestError } = require("../errors");

// Central stock shared by retail and wholesale. Every change goes through these
// functions inside the caller's transaction and is recorded in
// inventory_movements. available = on_hand - reserved.
//
// Lines are processed in variant_id order so concurrent orders always lock rows
// in the same order and cannot deadlock. Guarded UPDATEs (WHERE available >= q)
// make overselling impossible even under concurrency.

function sortedLines(lines) {
  const byVariant = new Map();
  lines.forEach(function (line) {
    byVariant.set(line.variantId, (byVariant.get(line.variantId) || 0) + line.quantity);
  });
  return Array.from(byVariant.entries())
    .sort(function (a, b) { return a[0] - b[0]; })
    .map(function (entry) { return { variantId: entry[0], quantity: entry[1] }; });
}

async function recordMovement(tx, variantId, onHandChange, reservedChange, reason, context) {
  await tx.query(
    `INSERT INTO inventory_movements (variant_id, on_hand_change, reserved_change, reason, order_id, note, actor_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [variantId, onHandChange, reservedChange, reason, context.orderId || null, context.note || "", context.actorUserId || null]
  );
}

async function outOfStockError(tx, variantId, quantity) {
  const row = await tx.one(
    `SELECT p.name, v.label, GREATEST(i.on_hand - i.reserved, 0) AS available
     FROM product_variants v JOIN products p ON p.id = v.product_id
     LEFT JOIN inventory i ON i.variant_id = v.id WHERE v.id = $1`,
    [variantId]
  );
  const name = row ? row.name + " (" + row.label + ")" : "A product";
  const available = row && row.available ? row.available : 0;
  const error = new RequestError(
    available > 0
      ? name + ": only " + available + " left in stock, but " + quantity + " requested."
      : name + " is out of stock.",
    409
  );
  error.code = "OUT_OF_STOCK";
  error.details = { variantId: variantId, available: available };
  return error;
}

// Holds stock for an order awaiting payment.
async function reserve(tx, lines, context) {
  for (const line of sortedLines(lines)) {
    const result = await tx.query(
      `UPDATE inventory SET reserved = reserved + $2
       WHERE variant_id = $1 AND on_hand - reserved >= $2`,
      [line.variantId, line.quantity]
    );
    if (result.rowCount !== 1) throw await outOfStockError(tx, line.variantId, line.quantity);
    await recordMovement(tx, line.variantId, 0, line.quantity, "reserve", context);
  }
}

// Returns reserved stock to available (payment window expired, order cancelled).
async function release(tx, lines, context) {
  for (const line of sortedLines(lines)) {
    const result = await tx.query(
      "UPDATE inventory SET reserved = reserved - $2 WHERE variant_id = $1 AND reserved >= $2",
      [line.variantId, line.quantity]
    );
    if (result.rowCount !== 1) throw new Error("Inventory reservation mismatch for variant " + line.variantId);
    await recordMovement(tx, line.variantId, 0, -line.quantity, "release", context);
  }
}

// Converts a reservation into a sale (payment received).
async function commitReserved(tx, lines, context) {
  for (const line of sortedLines(lines)) {
    const result = await tx.query(
      `UPDATE inventory SET on_hand = on_hand - $2, reserved = reserved - $2
       WHERE variant_id = $1 AND reserved >= $2 AND on_hand >= $2`,
      [line.variantId, line.quantity]
    );
    if (result.rowCount !== 1) throw new Error("Inventory reservation mismatch for variant " + line.variantId);
    await recordMovement(tx, line.variantId, -line.quantity, -line.quantity, "commit", context);
  }
}

// Sells available stock directly (cash on delivery, or a late payment).
async function commitDirect(tx, lines, context) {
  for (const line of sortedLines(lines)) {
    const result = await tx.query(
      `UPDATE inventory SET on_hand = on_hand - $2
       WHERE variant_id = $1 AND on_hand - reserved >= $2`,
      [line.variantId, line.quantity]
    );
    if (result.rowCount !== 1) throw await outOfStockError(tx, line.variantId, line.quantity);
    await recordMovement(tx, line.variantId, -line.quantity, 0, "commit", context);
  }
}

// Puts sold stock back (cancelled before dispatch, or returned).
async function restock(tx, lines, reason, context) {
  for (const line of sortedLines(lines)) {
    await tx.query("UPDATE inventory SET on_hand = on_hand + $2 WHERE variant_id = $1", [line.variantId, line.quantity]);
    await recordMovement(tx, line.variantId, line.quantity, 0, reason, context);
  }
}

// Admin stock correction. `change` may be negative but cannot take stock below
// what is reserved for unpaid orders.
async function adjust(tx, variantId, change, context) {
  if (!Number.isInteger(change) || change === 0) throw new RequestError("Enter a whole-number stock change.");
  const row = await tx.one(
    `UPDATE inventory SET on_hand = on_hand + $2
     WHERE variant_id = $1 AND on_hand + $2 >= reserved
     RETURNING on_hand, reserved`,
    [variantId, change]
  );
  if (!row) {
    const exists = await tx.one("SELECT on_hand, reserved FROM inventory WHERE variant_id = $1", [variantId]);
    if (!exists) throw new RequestError("Product variant not found.", 404);
    throw new RequestError("Stock cannot go below the " + exists.reserved + " units reserved for unpaid orders.", 409);
  }
  await recordMovement(tx, variantId, change, 0, "adjustment", context);
  return row;
}

module.exports = { reserve, release, commitReserved, commitDirect, restock, adjust };
