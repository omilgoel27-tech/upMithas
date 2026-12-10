"use strict";
const express = require("express");
const { RequestError, asyncRoute } = require("../errors");
const { enqueueEmail } = require("../services/email");
const templates = require("../services/email-templates");
const { requireObject, requireText, optionalText, emailPattern, phonePattern, gstinPattern } = require("../validation");

const requirementOptions = ["50-100", "101-500", "501-1000", "1000+"];

function wholesaleRoutes(deps) {
  const db = deps.db;
  const router = express.Router();

  router.post("/", deps.limits.wholesale, deps.auth.authenticate, asyncRoute(async function (request, response) {
    const body = requireObject(request.body, "Invalid inquiry details.");
    const name = requireText(body.name, "name", 100);
    const company = requireText(body.company, "company", 150);
    const email = requireText(body.email, "email", 254).toLowerCase();
    const phone = optionalText(body.phone);
    const gstin = optionalText(body.gstin).toUpperCase();
    const requirement = requireText(body.requirement, "monthly requirement", 50);
    const message = optionalText(body.message).slice(0, 2000);
    if (!emailPattern.test(email)) throw new RequestError("Please provide a valid email address.");
    if (phone && !phonePattern.test(phone)) throw new RequestError("Please provide a valid phone number.");
    if (gstin && !gstinPattern.test(gstin)) throw new RequestError("Please enter a valid 15-character GSTIN.");
    if (!requirementOptions.includes(requirement)) throw new RequestError("Please select a valid monthly requirement.");

    const lead = await db.transaction(async function (tx) {
      const row = await tx.one(
        `INSERT INTO wholesale_enquiries (user_id, name, company, email, phone, gstin, requirement, message)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [request.user ? request.user.id : null, name, company, email, phone, gstin, requirement, message]
      );
      const adminEmail = (await deps.settings.get("notifications", tx)).adminEmail;
      if (adminEmail) {
        const business = await deps.settings.get("business", tx);
        await enqueueEmail(tx, Object.assign(templates.adminAlert(business, "New wholesale enquiry from " + company,
          name + " (" + email + (phone ? ", " + phone : "") + ") asked about " + requirement + " kg per month.\n\n" + message +
          "\n\n" + deps.config.publicBaseUrl + "/admin.html#enquiries/" + row.id), { to: adminEmail }));
      }
      return row;
    });
    response.status(201).json({ success: true, leadId: lead.id });
  }, "Could not save wholesale inquiry", "Could not submit inquiry. Please try again."));

  return router;
}

module.exports = { wholesaleRoutes };
