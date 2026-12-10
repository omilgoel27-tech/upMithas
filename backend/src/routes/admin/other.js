"use strict";
const express = require("express");
const { RequestError, asyncRoute } = require("../../errors");
const { requireRole } = require("../../auth");
const { optionalText } = require("../../validation");
const quotations = require("../../services/quotations");
const { missingBusinessDetails } = require("../../services/settings");
const { idParam, audit, pageParams } = require("./util");

const adminOnly = requireRole(["admin"]);

function adminOtherRoutes(deps) {
  const db = deps.db;
  const router = express.Router();

  router.get("/dashboard", asyncRoute(async function (request, response) {
    const counts = await db.one(
      `SELECT
         (SELECT count(*) FROM orders WHERE needs_attention)::int AS attention,
         (SELECT count(*) FROM orders WHERE status = 'confirmed')::int AS to_pack,
         (SELECT count(*) FROM orders WHERE status = 'processing')::int AS to_ship,
         (SELECT count(*) FROM orders WHERE status = 'pending_payment')::int AS awaiting_payment,
         (SELECT count(*) FROM payments WHERE provider = 'bank_transfer' AND status = 'submitted')::int AS transfers_to_verify,
         (SELECT count(*) FROM wholesale_enquiries WHERE status = 'new')::int AS new_enquiries,
         (SELECT count(*) FROM inventory WHERE on_hand - reserved <= low_stock_threshold)::int AS low_stock,
         (SELECT count(*) FROM email_outbox WHERE status = 'failed')::int AS failed_emails`
    );
    const settings = await deps.settings.getAll();
    response.json({
      counts: counts,
      // Lets the owner check TRUST_PROXY: this should be their own public IP.
      requestIp: request.ip,
      missingBusinessDetails: missingBusinessDetails(settings),
      integrations: {
        razorpay: deps.razorpay ? (deps.razorpay.keyId.startsWith("rzp_live_") ? "live" : "test") : "not configured",
        razorpayWebhooks: deps.config.razorpay.webhookSecret ? "configured" : "not configured",
        email: deps.config.email.transport,
        shipping: deps.config.shipping.provider,
      },
    });
  }));

  // Wholesale enquiries.
  router.get("/enquiries", asyncRoute(async function (request, response) {
    const page = pageParams(request.query);
    const status = typeof request.query.status === "string" ? request.query.status : "";
    response.json({
      enquiries: await db.many(
        "SELECT * FROM wholesale_enquiries WHERE ($1 = '' OR status = $1) ORDER BY id DESC LIMIT $2 OFFSET $3",
        [status, page.limit, page.offset]
      ),
    });
  }));

  router.put("/enquiries/:id", asyncRoute(async function (request, response) {
    const body = request.body || {};
    if (!["new", "in_review", "quoted", "closed"].includes(body.status)) throw new RequestError("Invalid status.");
    const row = await db.one(
      "UPDATE wholesale_enquiries SET status = $2, admin_note = $3 WHERE id = $1 RETURNING *",
      [idParam(request.params.id), body.status, optionalText(body.adminNote).slice(0, 2000)]
    );
    if (!row) throw new RequestError("Enquiry not found.", 404);
    response.json({ enquiry: row });
  }));

  // Quotations.
  router.get("/quotations", asyncRoute(async function (request, response) {
    const page = pageParams(request.query);
    response.json({ quotations: await db.many("SELECT q.*, o.order_number FROM quotations q LEFT JOIN orders o ON o.quotation_id = q.id ORDER BY q.id DESC LIMIT $1 OFFSET $2", [page.limit, page.offset]) });
  }));

  router.get("/quotations/:id", asyncRoute(async function (request, response) {
    const quote = await db.one("SELECT * FROM quotations WHERE id = $1", [idParam(request.params.id)]);
    if (!quote) throw new RequestError("Quotation not found.", 404);
    response.json({ quotation: quote, items: await quotations.quoteItems(db, quote.id) });
  }));

  router.post("/quotations", asyncRoute(async function (request, response) {
    const quote = await quotations.createDraft(db, request.body, request.user.id);
    await audit(db, request, "quotation_created", "quotation", quote.quote_number, { totalPaise: quote.total_paise });
    response.status(201).json({ quotation: quote });
  }, "Could not create quotation"));

  router.put("/quotations/:id", asyncRoute(async function (request, response) {
    const quote = await quotations.updateDraft(db, idParam(request.params.id), request.body);
    await audit(db, request, "quotation_updated", "quotation", quote.quote_number, { totalPaise: quote.total_paise });
    response.json({ quotation: quote });
  }, "Could not update quotation"));

  router.post("/quotations/:id/send", asyncRoute(async function (request, response) {
    const quote = await quotations.sendQuote(deps, idParam(request.params.id), request.body && request.body.validDays);
    await audit(db, request, "quotation_sent", "quotation", quote.quote_number, { validUntil: quote.valid_until });
    response.json({ quotation: quote });
  }, "Could not send quotation"));

  router.post("/quotations/:id/cancel", asyncRoute(async function (request, response) {
    const quote = await quotations.cancelQuote(db, idParam(request.params.id));
    await audit(db, request, "quotation_cancelled", "quotation", quote.quote_number, {});
    response.json({ quotation: quote });
  }, "Could not cancel quotation"));

  // Customers.
  router.get("/customers", asyncRoute(async function (request, response) {
    const page = pageParams(request.query);
    const search = typeof request.query.q === "string" ? request.query.q.trim().toLowerCase().slice(0, 100) : "";
    response.json({
      customers: await db.many(
        `SELECT u.id, u.name, u.email, u.phone, u.role, u.customer_type, u.company_name, u.gstin, u.email_verified_at, u.disabled_at, u.created_at,
                (SELECT count(*) FROM orders o WHERE o.user_id = u.id)::int AS order_count
         FROM users u
         WHERE ($1 = '' OR u.email LIKE '%' || $1 || '%' OR lower(u.name) LIKE '%' || $1 || '%' OR u.phone LIKE '%' || $1 || '%')
         ORDER BY u.id DESC LIMIT $2 OFFSET $3`,
        [search, page.limit, page.offset]
      ),
    });
  }));

  router.put("/customers/:id", adminOnly, asyncRoute(async function (request, response) {
    const body = request.body || {};
    const id = idParam(request.params.id);
    if (id === request.user.id) throw new RequestError("You cannot change your own role or disable yourself.", 409);
    if (body.role !== undefined && !["customer", "staff", "admin"].includes(body.role)) throw new RequestError("Invalid role.");
    const row = await db.transaction(async function (tx) {
      const target = await tx.one("SELECT * FROM users WHERE id = $1 FOR UPDATE", [id]);
      if (!target) throw new RequestError("Customer not found.", 404);
      if (body.role && body.role !== "customer" && !target.email_verified_at) throw new RequestError("Only accounts with a confirmed email can be staff or admin.", 409);
      const updated = await tx.one(
        `UPDATE users SET role = COALESCE($2, role),
                disabled_at = CASE WHEN $3::boolean IS NULL THEN disabled_at WHEN $3 THEN COALESCE(disabled_at, now()) ELSE NULL END
         WHERE id = $1 RETURNING id, name, email, role, disabled_at`,
        [id, body.role || null, typeof body.disabled === "boolean" ? body.disabled : null]
      );
      // A role change or disabling ends the person's sessions.
      if ((body.role && body.role !== target.role) || body.disabled === true) await tx.query("DELETE FROM sessions WHERE user_id = $1", [id]);
      await audit(tx, request, "customer_updated", "user", id, { role: body.role, disabled: body.disabled });
      return updated;
    });
    response.json({ customer: row });
  }, "Could not update customer"));

  // Business settings: admins only.
  router.get("/settings", adminOnly, asyncRoute(async function (_request, response) {
    const all = await deps.settings.getAll();
    response.json({ settings: all, missingBusinessDetails: missingBusinessDetails(all) });
  }));

  router.put("/settings/:group", adminOnly, asyncRoute(async function (request, response) {
    const saved = await db.transaction(async function (tx) {
      const value = await deps.settings.update(request.params.group, request.body, request.user.id, tx);
      await audit(tx, request, "settings_updated", "settings", request.params.group, { fields: Object.keys(request.body || {}) });
      return value;
    });
    response.json({ settings: saved });
  }, "Could not save settings"));

  router.get("/audit-log", adminOnly, asyncRoute(async function (request, response) {
    const page = pageParams(request.query);
    response.json({
      entries: await db.many(
        "SELECT a.*, u.email AS actor_email FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id ORDER BY a.id DESC LIMIT $1 OFFSET $2",
        [page.limit, page.offset]
      ),
    });
  }));

  return router;
}

module.exports = { adminOtherRoutes };
