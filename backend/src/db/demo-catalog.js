"use strict";

// The demo catalogue that the original site showed (names, images and the
// ₹160 per 1 kg price come from the existing pages). For local development and
// tests only. The real catalogue and prices must be entered by the owner.
const demoCatalog = [
  { category: { slug: "gud", name: "Gud" }, product: { slug: "classic-gud-blocks", name: "Classic Gud Blocks", image: "images/gud.png" }, sku: "GUD-1KG" },
  { category: { slug: "shakar", name: "Shakar" }, product: { slug: "pure-shakar-powder", name: "Pure Shakar Powder", image: "images/pure-jaggery.jpg" }, sku: "SHAKAR-1KG" },
  { category: { slug: "khand", name: "Khand" }, product: { slug: "desi-khand", name: "Desi Khand", image: "images/khand.png" }, sku: "KHAND-1KG" },
];

async function seedDemoCatalog(db, options) {
  const stock = options && options.stock !== undefined ? options.stock : 100;
  return db.transaction(async function (tx) {
    const variants = {};
    let order = 0;
    for (const entry of demoCatalog) {
      order += 1;
      const category = await tx.one(
        `INSERT INTO categories (slug, name, sort_order) VALUES ($1, $2, $3)
         ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [entry.category.slug, entry.category.name, order]
      );
      const product = await tx.one(
        `INSERT INTO products (slug, name, category_id, sort_order) VALUES ($1, $2, $3, $4)
         ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [entry.product.slug, entry.product.name, category.id, order]
      );
      await tx.query("DELETE FROM product_images WHERE product_id = $1", [product.id]);
      await tx.query("INSERT INTO product_images (product_id, url, alt) VALUES ($1, $2, $3)", [product.id, entry.product.image, entry.product.name]);
      const variant = await tx.one(
        `INSERT INTO product_variants (product_id, sku, label, weight_grams, price_paise)
         VALUES ($1, $2, '1kg', 1000, 16000)
         ON CONFLICT (sku) DO UPDATE SET price_paise = EXCLUDED.price_paise RETURNING id`,
        [product.id, entry.sku]
      );
      await tx.query(
        `INSERT INTO inventory (variant_id, on_hand, low_stock_threshold) VALUES ($1, $2, 10)
         ON CONFLICT (variant_id) DO NOTHING`,
        [variant.id, stock]
      );
      variants[entry.sku] = variant.id;
    }
    return variants;
  });
}

module.exports = { seedDemoCatalog, demoCatalog };
