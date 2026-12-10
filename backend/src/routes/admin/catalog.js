"use strict";
const express = require("express");
const { RequestError, asyncRoute } = require("../../errors");
const { requireRole } = require("../../auth");
const { requireText, optionalText, isPlainObject } = require("../../validation");
const inventory = require("../../services/inventory");
const { idParam, intField, boolField, slugField, audit } = require("./util");

const adminOnly = requireRole(["admin"]);

function productInput(body) {
  if (!isPlainObject(body)) throw new RequestError("Invalid product.");
  const hsn = optionalText(body.hsnCode);
  if (hsn && !/^[0-9]{4,8}$/.test(hsn)) throw new RequestError("HSN code must be 4 to 8 digits.");
  const images = body.images === undefined ? undefined : body.images;
  if (images !== undefined && (!Array.isArray(images) || images.length > 10)) throw new RequestError("Images must be a list (up to 10).");
  return {
    slug: slugField(body.slug, "Product slug"),
    name: requireText(body.name, "product name", 150),
    categoryId: body.categoryId === null || body.categoryId === undefined ? null : idParam(body.categoryId),
    shortDescription: optionalText(body.shortDescription).slice(0, 300),
    description: optionalText(body.description).slice(0, 5000),
    ingredients: optionalText(body.ingredients).slice(0, 2000),
    hsnCode: hsn,
    gstRateBp: intField(body.gstRateBp === undefined ? null : body.gstRateBp, "GST rate (basis points)", { nullable: true, max: 2800 }),
    isActive: boolField(body.isActive, "Active", true),
    sortOrder: intField(body.sortOrder === undefined ? 0 : body.sortOrder, "Sort order", { max: 100000 }),
    images: images && images.map(function (image) {
      if (!isPlainObject(image) || typeof image.url !== "string" || !/^(images\/[A-Za-z0-9_\-./]+|https:\/\/[^\s"'<>]+)$/.test(image.url) || image.url.includes("..")) {
        throw new RequestError("Image URLs must be images/... paths on this site or https:// links.");
      }
      return { url: image.url, alt: optionalText(image.alt).slice(0, 200) };
    }),
  };
}

function variantInput(body) {
  if (!isPlainObject(body)) throw new RequestError("Invalid variant.");
  const sku = requireText(body.sku, "SKU", 40).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(sku)) throw new RequestError("SKU must use capital letters, numbers and hyphens.");
  const price = intField(body.pricePaise, "Price (paise)", { min: 1 });
  const mrp = intField(body.mrpPaise === undefined ? null : body.mrpPaise, "MRP (paise)", { nullable: true, min: 1 });
  if (mrp !== null && mrp < price) throw new RequestError("MRP cannot be lower than the selling price.");
  return {
    sku: sku,
    label: requireText(body.label, "size label", 50),
    weightGrams: intField(body.weightGrams, "Weight (grams)", { min: 1, max: 1000000 }),
    pricePaise: price,
    mrpPaise: mrp,
    wholesalePricePaise: intField(body.wholesalePricePaise === undefined ? null : body.wholesalePricePaise, "Wholesale price (paise)", { nullable: true, min: 1 }),
    maxPerOrder: intField(body.maxPerOrder === undefined ? 99 : body.maxPerOrder, "Maximum per order", { min: 1, max: 100000 }),
    codAllowed: boolField(body.codAllowed, "COD allowed", true),
    isActive: boolField(body.isActive, "Active", true),
    sortOrder: intField(body.sortOrder === undefined ? 0 : body.sortOrder, "Sort order", { max: 100000 }),
    lowStockThreshold: intField(body.lowStockThreshold === undefined ? 0 : body.lowStockThreshold, "Low-stock level", { max: 1000000 }),
  };
}

function uniqueViolation(error, message) {
  if (error && error.code === "23505") return new RequestError(message, 409);
  return error;
}

function adminCatalogRoutes(deps) {
  const db = deps.db;
  const router = express.Router();

  router.get("/categories", asyncRoute(async function (_request, response) {
    response.json({ categories: await db.many("SELECT * FROM categories ORDER BY sort_order, id") });
  }));

  router.post("/categories", adminOnly, asyncRoute(async function (request, response) {
    const body = request.body || {};
    const row = await db.transaction(async function (tx) {
      const created = await tx.one(
        "INSERT INTO categories (slug, name, description, sort_order, is_active) VALUES ($1, $2, $3, $4, $5) RETURNING *",
        [slugField(body.slug, "Category slug"), requireText(body.name, "category name", 100), optionalText(body.description).slice(0, 1000),
          intField(body.sortOrder === undefined ? 0 : body.sortOrder, "Sort order"), boolField(body.isActive, "Active", true)]
      ).catch(function (error) { throw uniqueViolation(error, "A category with this slug already exists."); });
      await audit(tx, request, "category_created", "category", created.id, { slug: created.slug });
      return created;
    });
    response.status(201).json({ category: row });
  }, "Could not create category"));

  router.put("/categories/:id", adminOnly, asyncRoute(async function (request, response) {
    const body = request.body || {};
    const row = await db.transaction(async function (tx) {
      const updated = await tx.one(
        "UPDATE categories SET slug = $2, name = $3, description = $4, sort_order = $5, is_active = $6 WHERE id = $1 RETURNING *",
        [idParam(request.params.id), slugField(body.slug, "Category slug"), requireText(body.name, "category name", 100),
          optionalText(body.description).slice(0, 1000), intField(body.sortOrder === undefined ? 0 : body.sortOrder, "Sort order"), boolField(body.isActive, "Active", true)]
      ).catch(function (error) { throw uniqueViolation(error, "A category with this slug already exists."); });
      if (!updated) throw new RequestError("Category not found.", 404);
      await audit(tx, request, "category_updated", "category", updated.id, body);
      return updated;
    });
    response.json({ category: row });
  }, "Could not update category"));

  router.get("/products", asyncRoute(async function (_request, response) {
    const products = await db.many(
      `SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id ORDER BY p.sort_order, p.id`
    );
    const variants = await db.many(
      `SELECT v.*, i.on_hand, i.reserved, i.low_stock_threshold FROM product_variants v
       LEFT JOIN inventory i ON i.variant_id = v.id ORDER BY v.sort_order, v.id`
    );
    const images = await db.many("SELECT * FROM product_images ORDER BY sort_order, id");
    response.json({
      products: products.map(function (p) {
        return Object.assign(p, {
          variants: variants.filter(function (v) { return v.product_id === p.id; }),
          images: images.filter(function (i) { return i.product_id === p.id; }),
        });
      }),
    });
  }));

  async function saveImages(tx, productId, images) {
    if (!images) return;
    await tx.query("DELETE FROM product_images WHERE product_id = $1", [productId]);
    for (let i = 0; i < images.length; i += 1) {
      await tx.query("INSERT INTO product_images (product_id, url, alt, sort_order) VALUES ($1, $2, $3, $4)", [productId, images[i].url, images[i].alt, i]);
    }
  }

  router.post("/products", adminOnly, asyncRoute(async function (request, response) {
    const input = productInput(request.body);
    const row = await db.transaction(async function (tx) {
      const created = await tx.one(
        `INSERT INTO products (slug, name, category_id, short_description, description, ingredients, hsn_code, gst_rate_bp, is_active, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [input.slug, input.name, input.categoryId, input.shortDescription, input.description, input.ingredients, input.hsnCode, input.gstRateBp, input.isActive, input.sortOrder]
      ).catch(function (error) { throw uniqueViolation(error, "A product with this slug already exists."); });
      await saveImages(tx, created.id, input.images);
      await audit(tx, request, "product_created", "product", created.id, { slug: created.slug });
      return created;
    });
    response.status(201).json({ product: row });
  }, "Could not create product"));

  router.put("/products/:id", adminOnly, asyncRoute(async function (request, response) {
    const input = productInput(request.body);
    const row = await db.transaction(async function (tx) {
      const updated = await tx.one(
        `UPDATE products SET slug = $2, name = $3, category_id = $4, short_description = $5, description = $6, ingredients = $7,
                hsn_code = $8, gst_rate_bp = $9, is_active = $10, sort_order = $11
         WHERE id = $1 RETURNING *`,
        [idParam(request.params.id), input.slug, input.name, input.categoryId, input.shortDescription, input.description, input.ingredients,
          input.hsnCode, input.gstRateBp, input.isActive, input.sortOrder]
      ).catch(function (error) { throw uniqueViolation(error, "A product with this slug already exists."); });
      if (!updated) throw new RequestError("Product not found.", 404);
      await saveImages(tx, updated.id, input.images);
      await audit(tx, request, "product_updated", "product", updated.id, { name: input.name, isActive: input.isActive, gstRateBp: input.gstRateBp, hsnCode: input.hsnCode });
      return updated;
    });
    response.json({ product: row });
  }, "Could not update product"));

  router.post("/products/:id/variants", adminOnly, asyncRoute(async function (request, response) {
    const input = variantInput(request.body);
    const productId = idParam(request.params.id);
    const row = await db.transaction(async function (tx) {
      if (!(await tx.one("SELECT id FROM products WHERE id = $1", [productId]))) throw new RequestError("Product not found.", 404);
      const created = await tx.one(
        `INSERT INTO product_variants (product_id, sku, label, weight_grams, price_paise, mrp_paise, wholesale_price_paise, max_per_order, cod_allowed, is_active, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
        [productId, input.sku, input.label, input.weightGrams, input.pricePaise, input.mrpPaise, input.wholesalePricePaise, input.maxPerOrder, input.codAllowed, input.isActive, input.sortOrder]
      ).catch(function (error) { throw uniqueViolation(error, "This SKU or size already exists."); });
      await tx.query("INSERT INTO inventory (variant_id, on_hand, low_stock_threshold) VALUES ($1, 0, $2)", [created.id, input.lowStockThreshold]);
      await audit(tx, request, "variant_created", "variant", created.id, { sku: input.sku, pricePaise: input.pricePaise });
      return created;
    });
    response.status(201).json({ variant: row });
  }, "Could not create variant"));

  // Price changes apply to new orders only; existing orders keep their prices.
  router.put("/variants/:id", adminOnly, asyncRoute(async function (request, response) {
    const input = variantInput(request.body);
    const row = await db.transaction(async function (tx) {
      const before = await tx.one("SELECT price_paise FROM product_variants WHERE id = $1", [idParam(request.params.id)]);
      if (!before) throw new RequestError("Variant not found.", 404);
      const updated = await tx.one(
        `UPDATE product_variants SET sku = $2, label = $3, weight_grams = $4, price_paise = $5, mrp_paise = $6, wholesale_price_paise = $7,
                max_per_order = $8, cod_allowed = $9, is_active = $10, sort_order = $11
         WHERE id = $1 RETURNING *`,
        [idParam(request.params.id), input.sku, input.label, input.weightGrams, input.pricePaise, input.mrpPaise, input.wholesalePricePaise,
          input.maxPerOrder, input.codAllowed, input.isActive, input.sortOrder]
      ).catch(function (error) { throw uniqueViolation(error, "This SKU or size already exists."); });
      await tx.query("UPDATE inventory SET low_stock_threshold = $2 WHERE variant_id = $1", [updated.id, input.lowStockThreshold]);
      await audit(tx, request, "variant_updated", "variant", updated.id, { sku: input.sku, pricePaise: input.pricePaise, previousPricePaise: before.price_paise, isActive: input.isActive });
      return updated;
    });
    response.json({ variant: row });
  }, "Could not update variant"));

  router.get("/inventory", asyncRoute(async function (request, response) {
    const lowOnly = request.query.low === "1";
    const rows = await db.many(
      `SELECT v.id AS variant_id, v.sku, v.label, p.name AS product_name, i.on_hand, i.reserved, i.on_hand - i.reserved AS available,
              i.low_stock_threshold, (i.on_hand - i.reserved) <= i.low_stock_threshold AS low
       FROM inventory i JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id
       WHERE ($1::boolean IS FALSE OR (i.on_hand - i.reserved) <= i.low_stock_threshold)
       ORDER BY p.sort_order, v.sort_order, v.id`,
      [lowOnly]
    );
    response.json({ inventory: rows });
  }));

  router.post("/inventory/:variantId/adjust", adminOnly, asyncRoute(async function (request, response) {
    const body = request.body || {};
    const note = requireText(body.note, "reason for the change", 300);
    const variantId = idParam(request.params.variantId);
    const row = await db.transaction(async function (tx) {
      const result = await inventory.adjust(tx, variantId, body.change, { actorUserId: request.user.id, note: note });
      await tx.query("UPDATE inventory SET low_stock_alerted_at = NULL WHERE variant_id = $1 AND on_hand - reserved > low_stock_threshold", [variantId]);
      await audit(tx, request, "stock_adjusted", "variant", variantId, { change: body.change, note: note });
      return result;
    });
    response.json({ inventory: row });
  }, "Could not adjust stock"));

  router.get("/inventory/:variantId/movements", asyncRoute(async function (request, response) {
    const rows = await db.many(
      `SELECT m.*, o.order_number, u.email AS actor_email FROM inventory_movements m
       LEFT JOIN orders o ON o.id = m.order_id LEFT JOIN users u ON u.id = m.actor_user_id
       WHERE m.variant_id = $1 ORDER BY m.id DESC LIMIT 200`,
      [idParam(request.params.variantId)]
    );
    response.json({ movements: rows });
  }));

  return router;
}

module.exports = { adminCatalogRoutes };
