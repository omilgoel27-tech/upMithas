"use strict";
const { enqueueEmail } = require("./email");
const templates = require("./email-templates");
const { customerOrderView, orderLink } = require("./orders");

// Builds the notify(tx, orderId, kind, message) hook used by the order
// services. Emails are queued in the same transaction as the order change.
function createNotifier(deps) {
  return async function notify(tx, orderId, kind, message) {
    const order = await tx.one("SELECT * FROM orders WHERE id = $1", [orderId]);
    if (!order) return;
    const business = await deps.settings.get("business", tx);
    if (kind === "needs_attention") {
      const adminEmail = (await deps.settings.get("notifications", tx)).adminEmail;
      if (!adminEmail) return;
      const email = templates.adminAlert(business, "Action needed: order " + order.order_number,
        message + "\n\nOrder: " + order.order_number + "\n" + deps.config.publicBaseUrl + "/admin.html#orders/" + order.order_number);
      return enqueueEmail(tx, Object.assign(email, { to: adminEmail }));
    }
    const view = await customerOrderView(tx, order);
    const link = orderLink(deps.config, order.order_number);
    let email;
    if (kind === "confirmed") email = templates.orderConfirmed(business, view, link);
    else if (kind === "cancelled") email = templates.orderCancelled(business, view, link);
    else if (kind === "shipped") email = templates.orderShipped(business, view, link);
    else if (kind === "bank_transfer") email = templates.bankTransferInstructions(business, await deps.settings.get("bankTransfer", tx), view, link);
    else if (kind === "refunded") email = templates.refundProcessed(business, view, message, link);
    else throw new Error("Unknown notification " + kind);
    await enqueueEmail(tx, Object.assign(email, { to: order.email }));
  };
}

module.exports = { createNotifier };
