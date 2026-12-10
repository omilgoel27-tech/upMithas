(function () {
  "use strict";
  // Product details page: product.html?slug=desi-khand. The block below uses
  // the same data attributes as the shop cards, so main.js handles size
  // selection and "Add to Cart".
  var slug = new URLSearchParams(window.location.search).get("slug") || "";

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function safeImage(url) {
    return typeof url === "string" && (/^https:\/\/[^\s"'<>]+$/.test(url) || (/^[A-Za-z0-9_\-./]+$/.test(url) && url.indexOf("..") === -1 && url.charAt(0) !== "/"));
  }
  function rupees(value) {
    return "₹" + Number(value).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  }

  function render(product) {
    document.title = product.name + " - UP Mithas";
    var detail = document.getElementById("product-detail");
    detail.setAttribute("data-category", product.category);
    detail.setAttribute("data-name", product.name);
    if (product.images[0]) detail.setAttribute("data-image", product.images[0].url);

    var images = document.getElementById("product-images");
    product.images.filter(function (image) { return safeImage(image.url); }).forEach(function (image) {
      var img = el("img", "w-full rounded-lg border border-primary/15 object-cover");
      img.src = image.url;
      img.alt = image.alt || product.name;
      images.appendChild(img);
    });

    var info = document.getElementById("product-info");
    if (product.categoryName) info.appendChild(el("p", "text-xs uppercase tracking-wider text-on-surface-variant", product.categoryName));
    info.appendChild(el("h1", "font-headline-sm text-3xl md:text-4xl font-semibold text-primary", product.name));
    if (product.shortDescription) info.appendChild(el("p", "text-lg text-on-surface-variant", product.shortDescription));

    var first = product.variants.find(function (v) { return v.inStock; }) || product.variants[0];
    var sizes = el("div", "flex flex-wrap gap-2");
    sizes.setAttribute("data-size-group", "");
    sizes.setAttribute("data-selected-size", first.size);
    sizes.setAttribute("role", "group");
    sizes.setAttribute("aria-label", "Size");
    product.variants.forEach(function (v) {
      var b = el("button", "px-4 py-2 rounded border " + (v === first ? "border-primary text-primary bg-primary/5" : "border-outline"), v.size);
      b.type = "button";
      b.setAttribute("data-size", v.size);
      b.setAttribute("data-price", v.price);
      b.setAttribute("data-sku", v.sku);
      b.setAttribute("data-in-stock", v.inStock ? "1" : "0");
      sizes.appendChild(b);
    });
    info.appendChild(sizes);
    var price = el("p", "font-headline-sm text-headline-sm text-secondary", rupees(first.price));
    price.setAttribute("data-price-display", "");
    info.appendChild(price);
    if (first.mrpPaise && first.mrpPaise > first.pricePaise) info.appendChild(el("p", "text-sm text-on-surface-variant", "MRP " + rupees(first.mrpPaise / 100) + " (inclusive of all taxes)"));
    var add = el("button", "w-full md:w-auto bg-primary text-on-primary px-10 py-3 rounded hover:bg-secondary transition-colors uppercase tracking-wider disabled:opacity-50", first.inStock ? "Add to Cart" : "Out of stock");
    add.type = "button";
    add.setAttribute("data-add-to-cart", "");
    add.disabled = !first.inStock;
    info.appendChild(add);

    if (product.description) {
      info.appendChild(el("h2", "font-headline-sm text-xl text-primary pt-4", "About this product"));
      product.description.split(/\n\s*\n/).forEach(function (p) { info.appendChild(el("p", "leading-relaxed", p.trim())); });
    }
    if (product.ingredients) {
      info.appendChild(el("h2", "font-headline-sm text-xl text-primary pt-4", "Ingredients"));
      info.appendChild(el("p", "leading-relaxed", product.ingredients));
    }
    document.getElementById("product-loading").classList.add("hidden");
    detail.classList.remove("hidden");
  }

  fetch("/api/products")
    .then(function (response) { return response.json(); })
    .then(function (data) {
      var product = (data.products || []).find(function (p) { return p.slug === slug; });
      if (!product) throw new Error("missing");
      render(product);
    })
    .catch(function () {
      document.getElementById("product-loading").classList.add("hidden");
      document.getElementById("product-missing").classList.remove("hidden");
    });
})();
