"use strict";
const express = require("express");
const { RequestError, sendError } = require("../errors");
const { requireObject, requireText, optionalText, emailPattern, phonePattern } = require("../validation");

const requirementOptions = ["50-100", "101-500", "501-1000", "1000+"];

function wholesaleRoutes(deps) {
  const db = deps.db;
  const router = express.Router();

  router.post("/", deps.limits.wholesale, async function (request, response) {
    try {
      const body = requireObject(request.body, "Invalid inquiry details.");
      const name = requireText(body.name, "name", 100);
      const company = requireText(body.company, "company", 150);
      const email = requireText(body.email, "email", 254).toLowerCase();
      const phone = optionalText(body.phone);
      const requirement = requireText(body.requirement, "monthly requirement", 50);
      const message = optionalText(body.message).slice(0, 2000);
      if (!emailPattern.test(email)) {
        throw new RequestError("Please provide a valid email address.");
      }
      if (phone && !phonePattern.test(phone)) {
        throw new RequestError("Please provide a valid phone number.");
      }
      if (!requirementOptions.includes(requirement)) {
        throw new RequestError("Please select a valid monthly requirement.");
      }

      const result = await db.run(
        `INSERT INTO wholesale_leads (name, company, email, phone, requirement, message)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [name, company, email, phone, requirement, message]
      );
      response.status(201).json({ success: true, leadId: result.lastID });
    } catch (error) {
      sendError(response, error, "Could not save wholesale inquiry:", "Could not submit inquiry. Please try again.");
    }
  });

  return router;
}

module.exports = { wholesaleRoutes };
