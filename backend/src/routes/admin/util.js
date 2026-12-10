"use strict";
const { RequestError } = require("../../errors");

function idParam(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new RequestError("Not found.", 404);
  return id;
}

function intField(value, label, options) {
  options = options || {};
  if (value === undefined && options.optional) return undefined;
  if (value === null && options.nullable) return null;
  if (!Number.isInteger(value) || value < (options.min === undefined ? 0 : options.min) || (options.max !== undefined && value > options.max)) {
    throw new RequestError(label + " must be a whole number" + (options.min > 0 ? " above " + (options.min - 1) : " of 0 or more") + ".");
  }
  return value;
}

function boolField(value, label, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new RequestError(label + " must be true or false.");
  return value;
}

function slugField(value, label) {
  if (typeof value !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(value) || value.length > 80) {
    throw new RequestError(label + " must use lowercase letters, numbers and hyphens.");
  }
  return value;
}

async function audit(executor, request, action, entityType, entityId, data) {
  await executor.query(
    "INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, data) VALUES ($1, $2, $3, $4, $5)",
    [request.user.id, action, entityType, String(entityId || ""), data || {}]
  );
}

function pageParams(query) {
  const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 200);
  const offset = Math.max(Number(query.offset) || 0, 0);
  return { limit: limit, offset: offset };
}

module.exports = { idParam, intField, boolField, slugField, audit, pageParams };
