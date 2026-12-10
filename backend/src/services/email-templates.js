"use strict";

// Plain-text email templates. Business details come from settings; nothing is
// invented. Amounts are in paise.

function money(paise) {
  return "₹" + (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 });
}

function footer(business) {
  const lines = ["", "—", business.tradeName || "UP Mithas"];
  if (business.supportEmail) lines.push("Email: " + business.supportEmail);
  if (business.supportPhone) lines.push("Phone: " + business.supportPhone);
  return lines.join("\n");
}

function verifyEmail(business, user, link) {
  return {
    template: "verify_email",
    to: user.email,
    subject: "Confirm your email address",
    text: "Hello " + user.name + ",\n\nPlease confirm your email address for your " + (business.tradeName || "UP Mithas") +
      " account by opening this link within 48 hours:\n\n" + link +
      "\n\nIf you did not create this account, you can ignore this email." + footer(business),
  };
}

function resetPassword(business, user, link) {
  return {
    template: "reset_password",
    to: user.email,
    subject: "Reset your password",
    text: "Hello " + user.name + ",\n\nSomeone asked to reset the password for your account. To choose a new password, open this link within 1 hour:\n\n" +
      link + "\n\nIf this wasn't you, ignore this email; your password will not change." + footer(business),
  };
}

function itemLines(items) {
  return items.map(function (item) {
    return "- " + item.qty + " × " + item.name + (item.size ? " (" + item.size + ")" : "") + ": " + money(item.lineTotal);
  }).join("\n");
}

function orderConfirmed(business, view, link) {
  const payment = view.paymentMethod === "cod" ? "Cash on delivery: please pay " + money(view.total) + " when your order arrives."
    : "Payment received: " + money(view.total) + ".";
  return {
    template: "order_confirmed",
    subject: "Order " + view.orderNumber + " confirmed",
    text: "Thank you for your order " + view.orderNumber + ".\n\n" + itemLines(view.items) +
      "\n\nTotal: " + money(view.total) + "\n" + payment + "\n\nView your order: " + link + footer(business),
  };
}

function orderCancelled(business, view, link) {
  return {
    template: "order_cancelled",
    subject: "Order " + view.orderNumber + " cancelled",
    text: "Your order " + view.orderNumber + " has been cancelled." + (view.cancelReason ? "\nReason: " + view.cancelReason : "") +
      (view.paymentStatus === "refund_pending" ? "\n\nYour payment will be refunded. We will email you when the refund is processed." : "") +
      "\n\nView your order: " + link + footer(business),
  };
}

function orderShipped(business, view, link) {
  const shipment = view.shipments[view.shipments.length - 1] || {};
  return {
    template: "order_shipped",
    subject: "Order " + view.orderNumber + " has shipped",
    text: "Good news: your order " + view.orderNumber + " is on its way." +
      (shipment.courier ? "\nCourier: " + shipment.courier : "") + (shipment.awb ? "\nTracking number (AWB): " + shipment.awb : "") +
      (shipment.trackingUrl ? "\nTrack it: " + shipment.trackingUrl : "") + "\n\nView your order: " + link + footer(business),
  };
}

function refundProcessed(business, view, amountPaise, link) {
  return {
    template: "refund_processed",
    subject: "Refund for order " + view.orderNumber,
    text: "We have refunded " + money(amountPaise) + " for your order " + view.orderNumber +
      ". Depending on your bank it can take a few working days to appear.\n\nView your order: " + link + footer(business),
  };
}

function quotationSent(business, quote, link) {
  return {
    template: "quotation_sent",
    to: quote.customer_email,
    subject: "Quotation " + quote.quote_number + " from " + (business.tradeName || "UP Mithas"),
    text: "Hello " + quote.customer_name + ",\n\nYour quotation " + quote.quote_number + " for " + money(quote.total_paise) +
      " is ready. It is valid until " + new Date(quote.valid_until).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }) +
      ".\n\nReview and accept it here (sign in with this email address): " + link + footer(business),
  };
}

function bankTransferInstructions(business, bank, view, link) {
  const details = [
    bank.accountName && "Account name: " + bank.accountName,
    bank.accountNumber && "Account number: " + bank.accountNumber,
    bank.ifsc && "IFSC: " + bank.ifsc,
    bank.bankName && "Bank: " + bank.bankName + (bank.branch ? ", " + bank.branch : ""),
    bank.upiId && "UPI: " + bank.upiId,
  ].filter(Boolean).join("\n");
  return {
    template: "bank_transfer_instructions",
    subject: "Payment details for order " + view.orderNumber,
    text: "Please transfer " + money(view.total) + " for order " + view.orderNumber + " to:\n\n" + details +
      "\n\nUse " + view.orderNumber + " as the payment reference, then enter your transaction reference (UTR) on your order page:\n" + link +
      "\n\nWe will confirm your order once the payment is verified." + footer(business),
  };
}

function lowStock(business, rows) {
  return {
    template: "low_stock",
    subject: "Low stock: " + rows.length + " item" + (rows.length === 1 ? "" : "s"),
    text: "These items are at or below their low-stock level:\n\n" +
      rows.map(function (r) { return "- " + r.product_name + " (" + r.label + ", " + r.sku + "): " + r.available + " available"; }).join("\n") +
      footer(business),
  };
}

function adminAlert(business, subject, text) {
  return { template: "admin_alert", subject: subject, text: text + footer(business) };
}

module.exports = {
  money, verifyEmail, resetPassword, orderConfirmed, orderCancelled, orderShipped, refundProcessed,
  quotationSent, bankTransferInstructions, lowStock, adminAlert,
};
