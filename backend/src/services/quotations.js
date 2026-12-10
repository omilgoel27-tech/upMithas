"use strict";
const { RequestError } = require("../errors");
const inventory = require("./inventory");
const { addEvent, nextNumber } = require("./orders");
const { enqueueEmail } = require("./email");
const templates = require("./email-templates");
const { isPlainObject, requireText, optionalText, emailPattern, phonePattern, gstinPattern } = require("../validation");

// Wholesale flow: enquiry -> admin drafts a quotation -> admin sends it ->
// customer (signed in with the quoted, verified email) accepts it -> a
// wholesale order is created with stock reserved -> payment by Razorpay or
// bank transfer (verified by an admin) -> confirmed.

const MAX_QUOTE_QUANTITY = 100000;

function validateQuoteInput(body) {
  if (!isPlainObject(body)) throw new RequestError("Invalid quotation.");
  const quote = {
    enquiryId: body.enquiryId ? Number(body.enquiryId) : null,
    customerEmail: requireText(body.customerEmail, "customer email", 254).toLowerCase(),
    customerName: requireText(body.customerName, "customer name", 100),
    customerPhone: optionalText(body.customerPhone),
    companyName: optionalText(body.companyName).slice(0, 150),
    gstin: optionalText(body.gstin).toUpperCase(),
    shippingPaise: body.shippingPaise === undefined ? 0 : body.shippingPaise,
    paymentMethods: Array.isArray(body.paymentMethods) && body.paymentMethods.length ? body.paymentMethods : ["razorpay", "bank_transfer"],
    notes: optionalText(body.notes).slice(0, 2000),
    terms: optionalText(body.terms).slice(0, 4000),
    items: body.items,
  };
  if (!emailPattern.test(quote.customerEmail)) throw new RequestError("Please enter a valid customer email.");
  if (quote.customerPhone && !phonePattern.test(quote.customerPhone)) throw new RequestError("Please enter a valid phone number.");
  if (quote.gstin && !gstinPattern.test(quote.gstin)) throw new RequestError("Please enter a valid 15-character GSTIN.");
  if (!Number.isInteger(quote.shippingPaise) || quote.shippingPaise < 0) throw new RequestError("Shipping must be a whole number of paise.");
  if (!quote.paymentMethods.every(function (m) { return ["razorpay", "bank_transfer"].includes(m); })) {
    throw new RequestError("Payment methods must be razorpay and/or bank_transfer.");
  }
  if (!Array.isArray(quote.items) || quote.items.length === 0 || quote.items.length > 50) throw new RequestError("Add at least one item.");
  quote.items = quote.items.map(function (item) {
    if (!isPlainObject(item)) throw new RequestError("Invalid quotation item.");
    const quantity = Number(item.quantity);
    const unitPricePaise = Number(item.unitPricePaise);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUOTE_QUANTITY) throw new RequestError("Invalid quantity.");
    if (!Number.isInteger(unitPricePaise) || unitPricePaise < 1) throw new RequestError("Unit prices must be whole numbers of paise above 0.");
    return { sku: requireText(item.sku, "SKU", 40).toUpperCase(), quantity: quantity, unitPricePaise: unitPricePaise, description: optionalText(item.description).slice(0, 200) };
  });
  return quote;
}

async function writeItems(tx, quotationId, items) {
  await tx.query("DELETE FROM quotation_items WHERE quotation_id = $1", [quotationId]);
  let subtotal = 0;
  for (const item of items) {
    const variant = await tx.one(
      `SELECT v.id, v.label, p.name FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.sku = $1`,
      [item.sku]
    );
    if (!variant) throw new RequestError("Unknown SKU: " + item.sku);
    const lineTotal = item.unitPricePaise * item.quantity;
    subtotal += lineTotal;
    await tx.query(
      `INSERT INTO quotation_items (quotation_id, variant_id, description, quantity, unit_price_paise, line_total_paise)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [quotationId, variant.id, item.description || variant.name + " (" + variant.label + ")", item.quantity, item.unitPricePaise, lineTotal]
    );
  }
  return subtotal;
}

async function createDraft(db, input, actorUserId) {
  const quote = validateQuoteInput(input);
  return db.transaction(async function (tx) {
    if (quote.enquiryId) {
      const enquiry = await tx.one("SELECT id FROM wholesale_enquiries WHERE id = $1", [quote.enquiryId]);
      if (!enquiry) throw new RequestError("Enquiry not found.", 404);
    }
    const quoteNumber = await nextNumber(tx, "quote_number_seq", "UPMQ");
    const user = await tx.one("SELECT id FROM users WHERE email = $1", [quote.customerEmail]);
    const row = await tx.one(
      `INSERT INTO quotations (quote_number, enquiry_id, user_id, customer_email, customer_name, customer_phone, company_name, gstin,
                               payment_methods, shipping_paise, total_paise, notes, terms, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, $11, $12, $13) RETURNING *`,
      [quoteNumber, quote.enquiryId, user ? user.id : null, quote.customerEmail, quote.customerName, quote.customerPhone,
        quote.companyName, quote.gstin, quote.paymentMethods, quote.shippingPaise, quote.notes, quote.terms, actorUserId]
    );
    const subtotal = await writeItems(tx, row.id, quote.items);
    await tx.query("UPDATE quotations SET subtotal_paise = $2, total_paise = $2 + shipping_paise WHERE id = $1", [row.id, subtotal]);
    if (quote.enquiryId) await tx.query("UPDATE wholesale_enquiries SET status = 'in_review' WHERE id = $1 AND status = 'new'", [quote.enquiryId]);
    return tx.one("SELECT * FROM quotations WHERE id = $1", [row.id]);
  });
}

async function updateDraft(db, quoteId, input) {
  const quote = validateQuoteInput(input);
  return db.transaction(async function (tx) {
    const existing = await tx.one("SELECT * FROM quotations WHERE id = $1 FOR UPDATE", [quoteId]);
    if (!existing) throw new RequestError("Quotation not found.", 404);
    if (existing.status !== "draft") throw new RequestError("Only draft quotations can be edited.", 409);
    const user = await tx.one("SELECT id FROM users WHERE email = $1", [quote.customerEmail]);
    await tx.query(
      `UPDATE quotations SET user_id = $2, customer_email = $3, customer_name = $4, customer_phone = $5, company_name = $6, gstin = $7,
              payment_methods = $8, shipping_paise = $9, total_paise = subtotal_paise + $9, notes = $10, terms = $11
       WHERE id = $1`,
      [quoteId, user ? user.id : null, quote.customerEmail, quote.customerName, quote.customerPhone, quote.companyName, quote.gstin,
        quote.paymentMethods, quote.shippingPaise, quote.notes, quote.terms]
    );
    const subtotal = await writeItems(tx, quoteId, quote.items);
    return tx.one("UPDATE quotations SET subtotal_paise = $2, total_paise = $2 + shipping_paise WHERE id = $1 RETURNING *", [quoteId, subtotal]);
  });
}

async function sendQuote(deps, quoteId, validDays) {
  return deps.db.transaction(async function (tx) {
    const quote = await tx.one("SELECT * FROM quotations WHERE id = $1 FOR UPDATE", [quoteId]);
    if (!quote) throw new RequestError("Quotation not found.", 404);
    if (quote.status !== "draft") throw new RequestError("This quotation has already been sent.", 409);
    if (quote.total_paise <= 0) throw new RequestError("The quotation total must be above zero.");
    const days = Number.isInteger(validDays) && validDays > 0 && validDays <= 90 ? validDays : (await deps.settings.get("wholesale", tx)).quoteValidityDays;
    const sent = await tx.one(
      `UPDATE quotations SET status = 'sent', sent_at = now(), valid_until = now() + make_interval(days => $2)
       WHERE id = $1 RETURNING *`,
      [quoteId, days]
    );
    if (sent.enquiry_id) await tx.query("UPDATE wholesale_enquiries SET status = 'quoted' WHERE id = $1", [sent.enquiry_id]);
    const business = await deps.settings.get("business", tx);
    await enqueueEmail(tx, templates.quotationSent(business, sent, deps.config.publicBaseUrl + "/account.html#quotes"));
    return sent;
  });
}

async function cancelQuote(db, quoteId) {
  const row = await db.one(
    "UPDATE quotations SET status = 'cancelled' WHERE id = $1 AND status IN ('draft', 'sent') RETURNING *",
    [quoteId]
  );
  if (!row) throw new RequestError("Only draft or sent quotations can be cancelled.", 409);
  return row;
}

async function expireQuotes(deps) {
  const result = await deps.db.query("UPDATE quotations SET status = 'expired' WHERE status = 'sent' AND valid_until < now()");
  return { expired: result.rowCount };
}

async function quoteItems(executor, quoteId) {
  return executor.many(
    `SELECT qi.description, qi.quantity, qi.unit_price_paise, qi.line_total_paise, v.sku, v.label, v.weight_grams, v.id AS variant_id,
            p.name AS product_name, p.hsn_code, p.gst_rate_bp
     FROM quotation_items qi JOIN product_variants v ON v.id = qi.variant_id JOIN products p ON p.id = v.product_id
     WHERE qi.quotation_id = $1 ORDER BY qi.id`,
    [quoteId]
  );
}

function customerQuoteView(quote, items) {
  return {
    quoteNumber: quote.quote_number,
    status: quote.status,
    validUntil: quote.valid_until,
    companyName: quote.company_name,
    customerName: quote.customer_name,
    paymentMethods: quote.payment_methods,
    subtotal: quote.subtotal_paise,
    shipping: quote.shipping_paise,
    total: quote.total_paise,
    notes: quote.notes,
    terms: quote.terms,
    items: items.map(function (item) {
      return { sku: item.sku, description: item.description, quantity: item.quantity, unitPrice: item.unit_price_paise, lineTotal: item.line_total_paise };
    }),
  };
}

// Quotations visible to a signed-in customer: only those sent to their
// verified email address.
async function listForCustomer(db, user) {
  if (!user.email_verified_at) return [];
  const quotes = await db.many(
    "SELECT * FROM quotations WHERE customer_email = $1 AND status <> 'draft' ORDER BY id DESC LIMIT 50",
    [user.email]
  );
  const views = [];
  for (const quote of quotes) {
    const expired = quote.status === "sent" && new Date(quote.valid_until) < new Date();
    views.push(customerQuoteView(Object.assign({}, quote, expired ? { status: "expired" } : {}), await quoteItems(db, quote.id)));
  }
  return views;
}

// Customer accepts a quotation: creates the wholesale order and reserves stock.
async function acceptQuote(deps, user, quoteNumber, input) {
  if (!user.email_verified_at) throw new RequestError("Please confirm your email address before accepting a quotation.", 403);
  const paymentMethod = input.paymentMethod;
  const created = await deps.db.transaction(async function (tx) {
    const quote = await tx.one("SELECT * FROM quotations WHERE quote_number = $1 FOR UPDATE", [quoteNumber]);
    if (!quote || quote.customer_email !== user.email || quote.status === "draft") throw new RequestError("Quotation not found.", 404);
    if (quote.status !== "sent") throw new RequestError("This quotation is no longer open (" + quote.status + ").", 409);
    if (new Date(quote.valid_until) < new Date()) {
      await tx.query("UPDATE quotations SET status = 'expired' WHERE id = $1", [quote.id]);
      throw new RequestError("This quotation has expired. Please contact us for a new one.", 409);
    }
    if (!quote.payment_methods.includes(paymentMethod)) throw new RequestError("Please choose one of the payment methods offered in the quotation.");
    if (paymentMethod === "razorpay" && !deps.razorpay) throw new RequestError("Online payment is not configured yet. Please choose bank transfer.", 503);

    const items = await quoteItems(tx, quote.id);
    const bank = await deps.settings.get("bankTransfer", tx);
    const orderNumber = await nextNumber(tx, "order_number_seq", "UPM");
    const lines = items.map(function (item) { return { variantId: item.variant_id, quantity: item.quantity }; });
    const order = await tx.one(
      `INSERT INTO orders (order_number, user_id, channel, quotation_id, status, payment_method, payment_status, stock_state,
                           reservation_expires_at, customer_name, email, phone, shipping_address, billing_address,
                           company_name, gstin, subtotal_paise, shipping_paise, total_paise)
       VALUES ($1, $2, 'wholesale', $3, 'pending_payment', $4, 'pending', 'reserved', now() + make_interval(days => $5),
               $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING *`,
      [orderNumber, user.id, quote.id, paymentMethod, bank.paymentWindowDays, input.deliveryAddress.name, user.email,
        input.deliveryAddress.phone, input.deliveryAddress, input.billingAddress, quote.company_name, quote.gstin,
        quote.subtotal_paise, quote.shipping_paise, quote.total_paise]
    );
    for (const item of items) {
      await tx.query(
        `INSERT INTO order_items (order_id, variant_id, sku, product_name, variant_label, hsn_code, gst_rate_bp, weight_grams,
                                  unit_price_paise, quantity, line_total_paise)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [order.id, item.variant_id, item.sku, item.product_name, item.label, item.hsn_code, item.gst_rate_bp, item.weight_grams,
          item.unit_price_paise, item.quantity, item.line_total_paise]
      );
    }
    await inventory.reserve(tx, lines, { orderId: order.id, actorUserId: user.id, note: "Quotation " + quote.quote_number });
    await tx.query("UPDATE quotations SET status = 'accepted', accepted_at = now(), user_id = $2 WHERE id = $1", [quote.id, user.id]);
    if (quote.enquiry_id) await tx.query("UPDATE wholesale_enquiries SET status = 'closed' WHERE id = $1", [quote.enquiry_id]);
    await addEvent(tx, order.id, "order_placed", { to: "pending_payment", actorType: "customer", actorUserId: user.id, data: { quotation: quote.quote_number, paymentMethod: paymentMethod } });
    if (paymentMethod === "bank_transfer" && deps.notify) await deps.notify(tx, order.id, "bank_transfer");
    return order;
  });

  if (paymentMethod !== "razorpay") return { order: created };
  let providerOrder;
  try {
    providerOrder = await deps.razorpay.client.orders.create({
      amount: created.total_paise, currency: "INR", receipt: created.order_number, notes: { order_number: created.order_number },
    });
  } catch (error) {
    // Keep the order and its reservation: the customer can switch to bank
    // transfer or retry from the order page; an admin is alerted.
    if (deps.notify) await deps.db.transaction(function (tx) { return deps.notify(tx, created.id, "needs_attention", "Razorpay could not create a payment for this wholesale order."); });
    deps.logger && deps.logger.error({ err: error, orderId: created.id }, "Razorpay order creation failed for wholesale order");
    return { order: created, razorpayError: true };
  }
  await deps.db.query(
    "INSERT INTO payments (order_id, provider, status, amount_paise, razorpay_order_id) VALUES ($1, 'razorpay', 'created', $2, $3)",
    [created.id, created.total_paise, providerOrder.id]
  );
  return { order: created, razorpayOrderId: providerOrder.id };
}

async function rejectQuote(db, user, quoteNumber) {
  const row = await db.one(
    `UPDATE quotations SET status = 'rejected' WHERE quote_number = $1 AND customer_email = $2 AND status = 'sent' RETURNING *`,
    [quoteNumber, user.email]
  );
  if (!row) throw new RequestError("Quotation not found or no longer open.", 404);
  return row;
}

module.exports = {
  createDraft, updateDraft, sendQuote, cancelQuote, expireQuotes, listForCustomer, acceptQuote, rejectQuote,
  quoteItems, customerQuoteView, validateQuoteInput,
};
