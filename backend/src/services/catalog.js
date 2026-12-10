"use strict";
const { RequestError } = require("../errors");
const { isPlainObject } = require("../validation");

const MAX_CART_LINES = 50;

function rupees(paise) {
  return paise / 100;
}

// Storefront catalogue: active products in active categories, with variants,
// images and whether each variant is in stock. Stock counts are not exposed.
async function listProducts(db, filters) {
  filters = filters || {};
  const params = [];
  const where = ["p.is_active", "(c.id IS NULL OR c.is_active)"];
  if (filters.category) {
    params.push(filters.category);
    where.push("c.slug = $" + params.length);
  }
  if (filters.search) {
    params.push("%" + filters.search.replace(/[\\%_]/g, "\\$&") + "%");
    where.push("(p.name ILIKE $" + params.length + " OR p.short_description ILIKE $" + params.length + ")");
  }
  const products = await db.many(
    `SELECT p.id, p.slug, p.name, p.short_description, p.description, p.ingredients,
            c.slug AS category_slug, c.name AS category_name
     FROM products p LEFT JOIN categories c ON c.id = p.category_id
     WHERE ${where.join(" AND ")}
     ORDER BY p.sort_order, p.id`,
    params
  );
  if (products.length === 0) return [];
  const ids = products.map(function (product) { return product.id; });
  const variants = await db.many(
    `SELECT v.id, v.product_id, v.sku, v.label, v.weight_grams, v.price_paise, v.mrp_paise, v.max_per_order, v.cod_allowed,
            COALESCE(i.on_hand - i.reserved, 0) AS available
     FROM product_variants v LEFT JOIN inventory i ON i.variant_id = v.id
     WHERE v.product_id = ANY($1) AND v.is_active
     ORDER BY v.sort_order, v.id`,
    [ids]
  );
  const images = await db.many(
    "SELECT product_id, url, alt FROM product_images WHERE product_id = ANY($1) ORDER BY sort_order, id",
    [ids]
  );

  return products
    .map(function (product) {
      const productVariants = variants.filter(function (v) { return v.product_id === product.id; });
      return {
        slug: product.slug,
        name: product.name,
        category: product.category_slug || "",
        categoryName: product.category_name || "",
        shortDescription: product.short_description,
        description: product.description,
        ingredients: product.ingredients,
        images: images
          .filter(function (image) { return image.product_id === product.id; })
          .map(function (image) { return { url: image.url, alt: image.alt || product.name }; }),
        variants: productVariants.map(function (v) {
          return {
            sku: v.sku,
            size: v.label,
            weightGrams: v.weight_grams,
            price: rupees(v.price_paise),
            pricePaise: v.price_paise,
            mrpPaise: v.mrp_paise,
            maxPerOrder: v.max_per_order,
            codAllowed: v.cod_allowed,
            inStock: v.available > 0,
          };
        }),
      };
    })
    .filter(function (product) { return product.variants.length > 0; });
}

async function listCategories(db) {
  return db.many(
    `SELECT slug, name, description FROM categories c
     WHERE is_active AND EXISTS (SELECT 1 FROM products p WHERE p.category_id = c.id AND p.is_active)
     ORDER BY sort_order, id`
  );
}

// Turns client cart lines into priced lines using database prices only.
// Accepts { sku, qty } and, for older pages, { name, size, qty } where an empty
// size means the product's first variant. Client prices are ignored.
async function priceCartLines(executor, items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_CART_LINES) {
    throw new RequestError("Your cart is empty or invalid.");
  }
  const requested = items.map(function (item) {
    if (!isPlainObject(item)) throw new RequestError("Your cart contains an invalid product.");
    const qty = Number(item.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 999) {
      throw new RequestError("Your cart contains an unavailable product or quantity.");
    }
    if (typeof item.sku === "string" && item.sku) return { sku: item.sku.trim().toUpperCase(), qty: qty };
    if (typeof item.name === "string" && item.name.trim()) {
      return { name: item.name.trim(), size: typeof item.size === "string" ? item.size.trim() : "", qty: qty };
    }
    throw new RequestError("Your cart contains an invalid product.");
  });

  const variantRows = await executor.many(
    `SELECT v.id, v.sku, v.label, v.weight_grams, v.price_paise, v.max_per_order, v.cod_allowed, v.sort_order,
            p.name AS product_name, p.hsn_code, p.gst_rate_bp
     FROM product_variants v
     JOIN products p ON p.id = v.product_id
     LEFT JOIN categories c ON c.id = p.category_id
     WHERE v.is_active AND p.is_active AND (c.id IS NULL OR c.is_active)
       AND (v.sku = ANY($1) OR p.name = ANY($2))
     ORDER BY v.sort_order, v.id`,
    [
      requested.filter(function (r) { return r.sku; }).map(function (r) { return r.sku; }),
      requested.filter(function (r) { return r.name; }).map(function (r) { return r.name; }),
    ]
  );

  const merged = new Map();
  requested.forEach(function (request) {
    const variant = request.sku
      ? variantRows.find(function (v) { return v.sku === request.sku; })
      : variantRows.find(function (v) { return v.product_name === request.name && (request.size === "" || v.label === request.size); });
    if (!variant) throw new RequestError("Your cart contains an unavailable product or quantity.");
    const existing = merged.get(variant.id);
    if (existing) existing.quantity += request.qty;
    else merged.set(variant.id, { variant: variant, quantity: request.qty });
  });

  const lines = Array.from(merged.values()).map(function (entry) {
    const v = entry.variant;
    if (entry.quantity > v.max_per_order) {
      throw new RequestError(
        "You can order at most " + v.max_per_order + " of " + v.product_name + " (" + v.label + ") online. " +
        "For bulk quantities please send a wholesale enquiry."
      );
    }
    return {
      variantId: v.id,
      sku: v.sku,
      productName: v.product_name,
      variantLabel: v.label,
      hsnCode: v.hsn_code,
      gstRateBp: v.gst_rate_bp,
      weightGrams: v.weight_grams,
      unitPricePaise: v.price_paise,
      quantity: entry.quantity,
      lineTotalPaise: v.price_paise * entry.quantity,
      codAllowed: v.cod_allowed,
    };
  });
  return lines;
}

// GST contained in a GST-inclusive amount, per line, when the rate is known.
function includedTaxPaise(lines) {
  return lines.reduce(function (total, line) {
    if (line.gstRateBp === null || line.gstRateBp === undefined) return total;
    return total + Math.round((line.lineTotalPaise * line.gstRateBp) / (10000 + line.gstRateBp));
  }, 0);
}

module.exports = { listProducts, listCategories, priceCartLines, includedTaxPaise };
