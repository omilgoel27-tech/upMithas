(function () {
  "use strict";
  // Admin panel. The server enforces every permission; this page only hides
  // actions the signed-in role cannot use. All values are rendered as text.

  // Each page renders into its own container ("mount"). Every page function
  // captures the mount that was current when it started, so a slow response
  // from a page the user has already left cannot overwrite the new page.
  var root = document.getElementById("admin-view");
  var mount = root;
  var me = null;
  var isAdmin = false;

  /* ---------- helpers ---------- */
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      if (key === "class") node.className = attrs[key];
      else if (key === "text") node.textContent = attrs[key];
      else if (key.indexOf("on") === 0) node.addEventListener(key.slice(2), attrs[key]);
      else if (attrs[key] !== undefined && attrs[key] !== null && attrs[key] !== false) node.setAttribute(key, attrs[key]);
    });
    (children || []).forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      node.appendChild(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
    });
    return node;
  }
  function money(paise) {
    return paise === null || paise === undefined ? "" : "₹" + (paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  }
  function rupeesToPaise(value) {
    var n = Number(String(value).replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) ? Math.round(n * 100) : NaN;
  }
  function when(value) {
    return value ? new Date(value).toLocaleString("en-IN") : "";
  }
  function api(method, url, body) {
    var options = { method: method, headers: {} };
    if (body !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    return fetch(url, options).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok) throw new Error(data.error || "Request failed (" + response.status + ")");
        return data;
      });
    });
  }
  function message(text, isError) {
    var box = document.getElementById("admin-message");
    box.textContent = text;
    box.className = "mb-4 rounded border p-3 text-sm " + (isError ? "border-red-700 text-red-700" : "border-green-700 text-green-700");
    window.scrollTo(0, 0);
  }
  function fail(error) { message(error.message, true); }
  function card(title, children) {
    return el("section", { class: "bg-white rounded-xl border border-primary/10 p-5 mb-6" }, [title ? el("h2", { class: "font-headline-sm text-xl text-primary mb-4", text: title }) : null].concat(children));
  }
  function table(headers, rows) {
    return el("div", { class: "overflow-x-auto" }, [
      el("table", { class: "w-full text-sm" }, [
        el("thead", {}, [el("tr", { class: "text-left border-b" }, headers.map(function (h) { return el("th", { class: "py-2 pr-4", text: h }); }))]),
        el("tbody", {}, rows.map(function (cells) {
          return el("tr", { class: "border-b border-primary/5 align-top" }, cells.map(function (c) { return el("td", { class: "py-2 pr-4" }, [c]); }));
        })),
      ]),
    ]);
  }
  function button(text, onclick, style) {
    return el("button", { type: "button", class: style || "bg-primary text-white rounded px-3 py-1 text-sm", onclick: onclick, text: text });
  }
  function input(name, value, attrs) {
    return el("input", Object.assign({ name: name, value: value === undefined || value === null ? "" : value, class: "rounded border border-outline/50 p-2 text-sm w-full" }, attrs || {}));
  }
  function field(label, control) {
    return el("label", { class: "block text-sm font-medium" }, [label, control]);
  }
  function link(text, hash) {
    return el("a", { href: hash, class: "text-secondary underline", text: text });
  }
  function ask(question, fallback) {
    var answer = window.prompt(question, fallback || "");
    return answer === null ? null : answer.trim();
  }

  /* ---------- navigation ---------- */
  var tabs = [
    ["dashboard", "Dashboard"], ["orders", "Orders"], ["products", "Products & stock"],
    ["enquiries", "Wholesale"], ["customers", "Customers"], ["settings", "Settings", true],
  ];
  function route() {
    var parts = (window.location.hash.slice(1) || "dashboard").split("/");
    document.getElementById("admin-message").className = "hidden";
    document.querySelectorAll("#admin-tabs a").forEach(function (a) {
      a.className = "px-3 py-1 rounded " + (a.getAttribute("data-tab") === parts[0] ? "bg-white text-primary" : "hover:bg-white/20");
    });
    mount = el("div");
    root.replaceChildren(mount);
    mount.appendChild(el("p", { text: "Loading..." }));
    var pages = { dashboard: dashboard, orders: parts[1] ? function () { orderDetail(decodeURIComponent(parts[1])); } : orders, products: products, enquiries: wholesale, customers: customers, settings: settings };
    (pages[parts[0]] || dashboard)();
  }

  /* ---------- dashboard ---------- */
  function dashboard() {
    var view = mount;
    api("GET", "/api/admin/dashboard").then(function (data) {
      var c = data.counts;
      var tiles = [
        ["Need attention", c.attention, "#orders?status=attention"], ["To pack", c.to_pack, "#orders?status=confirmed"],
        ["To ship", c.to_ship, "#orders?status=processing"], ["Awaiting payment", c.awaiting_payment, "#orders?status=pending_payment"],
        ["Bank transfers to verify", c.transfers_to_verify, "#orders?status=pending_payment"], ["New enquiries", c.new_enquiries, "#enquiries"],
        ["Low stock", c.low_stock, "#products"], ["Failed emails", c.failed_emails, "#dashboard"],
      ];
      var grid = el("div", { class: "grid grid-cols-2 md:grid-cols-4 gap-4 mb-6" }, tiles.map(function (t) {
        return el("a", { href: t[2].split("?")[0], class: "block bg-white rounded-xl border border-primary/10 p-4 hover:border-primary/40", onclick: function () { orderFilter = (t[2].split("status=")[1] || ""); } }, [
          el("p", { class: "text-3xl font-semibold text-primary", text: String(t[1]) }), el("p", { class: "text-sm text-on-surface-variant", text: t[0] }),
        ]);
      }));
      var integrations = data.integrations;
      var status = card("Setup status", [
        el("p", { class: "text-sm mb-2", text: "Your IP address as seen by the server: " + data.requestIp + " (if this is not your own public IP, TRUST_PROXY is wrong and rate limiting will misbehave)." }),
        el("p", { class: "text-sm mb-2", text: "Razorpay: " + integrations.razorpay + ", webhooks " + integrations.razorpayWebhooks + ". Email: " + integrations.email + ". Shipping: " + integrations.shipping + "." }),
        data.missingBusinessDetails.length
          ? el("p", { class: "text-sm text-red-700", text: "Business details still missing: " + data.missingBusinessDetails.join(", ") + "." })
          : el("p", { class: "text-sm text-green-700", text: "All required business details are filled in." }),
      ]);
      view.replaceChildren(grid, status);
    }).catch(fail);
  }

  /* ---------- orders ---------- */
  var orderFilter = "";
  function orders() {
    var view = mount;
    var search = input("q", "", { placeholder: "Order number, email, phone or name" });
    var status = el("select", { class: "rounded border border-outline/50 p-2 text-sm" }, [["", "All"], ["attention", "Needs attention"], ["pending_payment", "Awaiting payment"], ["confirmed", "Confirmed"], ["processing", "Processing"], ["shipped", "Shipped"], ["delivered", "Delivered"], ["cancelled", "Cancelled"]].map(function (o) {
      return el("option", { value: o[0], text: o[1] });
    }));
    status.value = orderFilter;
    var results = el("div");
    function load() {
      orderFilter = status.value;
      api("GET", "/api/admin/orders?status=" + encodeURIComponent(status.value) + "&q=" + encodeURIComponent(search.value)).then(function (data) {
        results.replaceChildren(table(["Order", "Placed", "Customer", "Payment", "Status", "Total"], data.orders.map(function (o) {
          return [
            el("span", {}, [link(o.order_number, "#orders/" + encodeURIComponent(o.order_number)), o.needs_attention ? el("span", { class: "ml-2 text-red-700 font-semibold", text: "!" }) : null, o.channel === "wholesale" ? el("span", { class: "ml-2 text-xs text-secondary", text: "wholesale" }) : null]),
            when(o.created_at), o.customer_name + " · " + o.email, o.payment_method + " / " + o.payment_status, o.status.replace(/_/g, " "), money(o.total_paise),
          ];
        })));
      }).catch(fail);
    }
    view.replaceChildren(card("Orders", [el("form", { class: "flex flex-wrap gap-3 mb-4", onsubmit: function (e) { e.preventDefault(); load(); } }, [search, status, button("Search", load)]), results]));
    status.addEventListener("change", load);
    load();
  }

  function orderDetail(orderNumber) {
    var view = mount;
    api("GET", "/api/admin/orders/" + encodeURIComponent(orderNumber)).then(function (data) {
      var o = data.order;
      var base = "/api/admin/orders/" + encodeURIComponent(o.order_number);
      function act(promise, done) { promise.then(function () { message(done); orderDetail(orderNumber); }).catch(fail); }
      var actions = [];
      data.allowedStatuses.forEach(function (s) {
        actions.push(button("Mark " + s.replace(/_/g, " "), function () {
          var restock = s === "returned" ? window.confirm("Put the returned items back into stock?") : false;
          act(api("POST", base + "/status", { status: s, restock: restock }), "Status updated.");
        }));
      });
      if (["confirmed", "processing"].includes(o.status) && !data.shipments.some(function (s) { return !["cancelled", "failed"].includes(s.status); })) {
        actions.push(button("Create shipment", function () { act(api("POST", base + "/shipments"), "Shipment created."); }));
      }
      if (["pending_payment", "confirmed", "processing"].includes(o.status)) {
        actions.push(button("Cancel order", function () {
          var reason = ask("Reason for cancelling (shown to the customer):");
          if (reason) act(api("POST", base + "/cancel", { reason: reason }), "Order cancelled.");
        }, "border border-red-700 text-red-700 rounded px-3 py-1 text-sm"));
      }
      if (isAdmin && o.payment_method === "bank_transfer" && o.status === "pending_payment") {
        actions.push(button("Verify bank transfer", function () {
          var amount = ask("Amount received in rupees (must equal " + money(o.total_paise) + "):", String(o.total_paise / 100));
          if (amount === null) return;
          var reference = ask("Bank reference / UTR (leave empty to use the one the customer gave):") || "";
          act(api("POST", base + "/bank-transfer/verify", { amountPaise: rupeesToPaise(amount), reference: reference }), "Payment verified and order confirmed.");
        }));
        if (data.payments.some(function (p) { return p.provider === "bank_transfer" && p.status === "submitted"; })) {
          actions.push(button("Reject reported transfer", function () {
            var reason = ask("Why is the transfer rejected?");
            if (reason) act(api("POST", base + "/bank-transfer/reject", { reason: reason }), "Transfer rejected.");
          }, "border border-red-700 text-red-700 rounded px-3 py-1 text-sm"));
        }
      }
      var refundable = o.amount_paid_paise - o.amount_refunded_paise;
      if (isAdmin && refundable > 0) {
        actions.push(button("Refund", function () {
          var amount = ask("Refund amount in rupees (up to " + money(refundable) + "):", String(refundable / 100));
          if (amount === null) return;
          var manual = o.payment_method !== "razorpay";
          var reference = manual ? ask("Reference of the refund you made (e.g. UTR):") : "";
          if (manual && !reference) return;
          var reason = ask("Reason (optional):") || "";
          act(api("POST", base + "/refunds", { amountPaise: rupeesToPaise(amount), reference: reference, reason: reason }), "Refund recorded.");
        }));
      }
      var note = el("textarea", { class: "w-full rounded border border-outline/50 p-2 text-sm", rows: "2" });
      note.value = o.admin_note || "";

      var a = o.shipping_address;
      view.replaceChildren(
        el("p", { class: "mb-4" }, [link("← All orders", "#orders")]),
        card("Order " + o.order_number, [
          el("p", { class: "mb-1", text: o.channel + " · " + o.status.replace(/_/g, " ") + " · " + o.payment_method + " / " + o.payment_status + " · placed " + when(o.created_at) }),
          o.needs_attention ? el("p", { class: "text-red-700 font-semibold mb-2", text: "Needs attention: see the history below." }) : null,
          el("p", { class: "text-sm mb-1", text: "Total " + money(o.total_paise) + " (items " + money(o.subtotal_paise) + ", delivery " + money(o.shipping_paise) + (o.cod_fee_paise ? ", COD fee " + money(o.cod_fee_paise) : "") + "). Paid " + money(o.amount_paid_paise) + ", refunded " + money(o.amount_refunded_paise) + "." }),
          el("p", { class: "text-sm mb-1", text: "Customer: " + o.customer_name + ", " + o.email + ", " + o.phone + (o.company_name ? " · " + o.company_name : "") + (o.gstin ? " · GSTIN " + o.gstin : "") }),
          el("p", { class: "text-sm mb-3", text: "Deliver to: " + [a.name, a.address, a.city, a.state, a.postalCode].join(", ") }),
          el("div", { class: "flex flex-wrap gap-2 mb-3" }, actions),
          el("p", { class: "text-xs text-on-surface-variant mb-3", text: "Customer link: " + data.customerLink }),
          field("Internal note", note),
          el("div", { class: "flex gap-2 mt-2" }, [
            button("Save note", function () { act(api("POST", base + "/note", { note: note.value }), "Note saved."); }),
            o.needs_attention ? button("Mark resolved", function () { act(api("POST", base + "/note", { note: note.value, resolved: true }), "Marked as resolved."); }) : null,
          ]),
        ]),
        card("Items", [table(["SKU", "Product", "Qty", "Unit", "Total"], data.items.map(function (i) {
          return [i.sku, i.product_name + " (" + i.variant_label + ")", String(i.quantity), money(i.unit_price_paise), money(i.line_total_paise)];
        }))]),
        card("Payments & refunds", [
          table(["Provider", "Status", "Amount", "Reference", "When"], data.payments.map(function (p) {
            return [p.provider, p.status, money(p.amount_paise), p.razorpay_payment_id || p.bank_reference || p.razorpay_order_id || "", when(p.updated_at)];
          }).concat(data.refunds.map(function (r) {
            return ["refund (" + r.method + ")", r.status, money(r.amount_paise), r.razorpay_refund_id || r.manual_reference || "", when(r.created_at)];
          }))),
        ]),
        card("Shipments", data.shipments.length ? data.shipments.map(function (s) {
          var controls = [];
          if (["created", "awb_assigned", "pickup_scheduled"].includes(s.status)) {
            controls.push(button("Cancel shipment", function () { act(api("POST", "/api/admin/shipments/" + s.id + "/cancel"), "Shipment cancelled."); }, "border border-red-700 text-red-700 rounded px-3 py-1 text-sm"));
          }
          if (s.provider === "mock" && !["delivered", "cancelled", "rto", "failed"].includes(s.status)) {
            ["in_transit", "out_for_delivery", "delivered", "rto"].forEach(function (st) {
              controls.push(button("Simulate " + st.replace(/_/g, " "), function () { act(api("POST", "/api/admin/shipments/" + s.id + "/simulate", { status: st }), "Simulated."); }, "border border-primary/40 text-primary rounded px-3 py-1 text-xs"));
            });
          }
          return el("div", { class: "border-b border-primary/10 py-2 text-sm" }, [
            el("p", { text: s.provider + " · " + s.status + (s.awb ? " · AWB " + s.awb : "") + (s.courier_name ? " · " + s.courier_name : "") + (s.error ? " · " + s.error : "") }),
            s.label_url && /^https:\/\//.test(s.label_url) ? el("a", { href: s.label_url, target: "_blank", rel: "noopener", class: "text-secondary underline", text: "Shipping label" }) : null,
            el("div", { class: "flex flex-wrap gap-2 mt-1" }, controls),
          ]);
        }) : [el("p", { class: "text-sm", text: "No shipments yet." })]),
        card("History", [table(["When", "Event", "Change", "By"], data.events.map(function (e) {
          return [when(e.created_at), e.event.replace(/_/g, " "), (e.from_status || "") + (e.to_status ? " → " + e.to_status : ""), e.actor_email || e.actor_type];
        }))])
      );
    }).catch(fail);
  }

  /* ---------- products and stock ---------- */
  function products() {
    var view = mount;
    Promise.all([api("GET", "/api/admin/products"), api("GET", "/api/admin/categories")]).then(function (results) {
      var list = results[0].products;
      var categories = results[1].categories;
      var children = [];
      if (isAdmin) children.push(card("Add a product", [productForm(null, categories)]), card("Categories", [categoryEditor(categories)]));
      list.forEach(function (p) {
        var variantRows = p.variants.map(function (v) {
          var stockButton = isAdmin ? button("Adjust stock", function () {
            var change = ask("Change in stock for " + v.sku + " (e.g. 50 or -3):");
            if (change === null) return;
            var note = ask("Reason (required):");
            if (!note) return;
            api("POST", "/api/admin/inventory/" + v.id + "/adjust", { change: Number(change), note: note }).then(function () { message("Stock updated."); products(); }).catch(fail);
          }, "border border-primary/40 text-primary rounded px-2 py-1 text-xs") : null;
          var editButton = isAdmin ? button("Edit", function () { editVariant(v); }, "border border-primary/40 text-primary rounded px-2 py-1 text-xs") : null;
          var low = v.on_hand - v.reserved <= v.low_stock_threshold;
          return [v.sku + (v.is_active ? "" : " (hidden)"), v.label, money(v.price_paise) + (v.mrp_paise ? " (MRP " + money(v.mrp_paise) + ")" : ""),
            el("span", { class: low ? "text-red-700 font-semibold" : "", text: (v.on_hand - v.reserved) + " available (" + v.on_hand + " in stock, " + v.reserved + " reserved)" }),
            el("div", { class: "flex gap-2" }, [stockButton, editButton])];
        });
        children.push(card(p.name + (p.is_active ? "" : " (hidden)"), [
          el("p", { class: "text-sm text-on-surface-variant mb-2", text: (p.category_name || "No category") + (p.hsn_code ? " · HSN " + p.hsn_code : " · HSN not set") + (p.gst_rate_bp !== null ? " · GST " + p.gst_rate_bp / 100 + "%" : " · GST rate not set") }),
          table(["SKU", "Size", "Price", "Stock", ""], variantRows),
          isAdmin ? el("details", { class: "mt-3" }, [el("summary", { class: "cursor-pointer text-sm text-secondary", text: "Edit product / add a size" }), productForm(p, categories), variantForm(p)]) : null,
        ]));
      });
      view.replaceChildren.apply(view, children);
    }).catch(fail);
  }

  function categoryEditor(categories) {
    var slug = input("slug", "", { placeholder: "slug e.g. sweets" });
    var name = input("name", "", { placeholder: "Name" });
    return el("div", {}, [
      el("p", { class: "text-sm mb-2", text: categories.map(function (c) { return c.name + " (" + c.slug + ")" + (c.is_active ? "" : " hidden"); }).join(", ") || "No categories yet." }),
      el("div", { class: "flex gap-2" }, [slug, name, button("Add category", function () {
        api("POST", "/api/admin/categories", { slug: slug.value.trim(), name: name.value.trim() }).then(function () { message("Category added."); products(); }).catch(fail);
      })]),
    ]);
  }

  function productForm(product, categories) {
    var p = product || {};
    var category = el("select", { name: "categoryId", class: "rounded border border-outline/50 p-2 text-sm w-full" }, [el("option", { value: "", text: "No category" })].concat(categories.map(function (c) {
      return el("option", { value: String(c.id), text: c.name });
    })));
    category.value = p.category_id ? String(p.category_id) : "";
    var description = el("textarea", { name: "description", rows: "3", class: "rounded border border-outline/50 p-2 text-sm w-full" });
    description.value = p.description || "";
    var ingredients = el("textarea", { name: "ingredients", rows: "2", class: "rounded border border-outline/50 p-2 text-sm w-full" });
    ingredients.value = p.ingredients || "";
    var active = el("input", { type: "checkbox", name: "isActive" });
    active.checked = product ? p.is_active : true;
    var form = el("form", { class: "grid md:grid-cols-2 gap-3 mt-3" }, [
      field("Name", input("name", p.name, { required: "required" })),
      field("URL slug", input("slug", p.slug, { required: "required", placeholder: "e.g. desi-khand" })),
      field("Category", category),
      field("Short description", input("shortDescription", p.short_description)),
      field("HSN code (from your CA)", input("hsnCode", p.hsn_code)),
      field("GST rate % (from your CA, empty if unknown)", input("gstRate", p.gst_rate_bp === null || p.gst_rate_bp === undefined ? "" : p.gst_rate_bp / 100)),
      field("Image (images/... or https://)", input("image", p.images && p.images[0] ? p.images[0].url : "")),
      el("label", { class: "flex items-center gap-2 text-sm" }, [active, "Visible in the shop"]),
      el("div", { class: "md:col-span-2" }, [field("Description", description)]),
      el("div", { class: "md:col-span-2" }, [field("Ingredients (exactly as on the label)", ingredients)]),
      el("div", {}, [el("button", { class: "bg-primary text-white rounded px-4 py-2 text-sm", text: product ? "Save product" : "Create product" })]),
    ]);
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var f = form.elements;
      var gst = f.gstRate.value.trim();
      var body = {
        name: f.name.value, slug: f.slug.value.trim(), categoryId: f.categoryId.value ? Number(f.categoryId.value) : null,
        shortDescription: f.shortDescription.value, description: f.description.value, ingredients: f.ingredients.value,
        hsnCode: f.hsnCode.value.trim(), gstRateBp: gst === "" ? null : Math.round(Number(gst) * 100), isActive: f.isActive.checked,
        images: f.image.value.trim() ? [{ url: f.image.value.trim(), alt: f.name.value }] : [],
      };
      api(product ? "PUT" : "POST", "/api/admin/products" + (product ? "/" + product.id : ""), body).then(function () { message("Product saved."); products(); }).catch(fail);
    });
    return form;
  }

  function variantFields(v) {
    v = v || {};
    var cod = el("input", { type: "checkbox", name: "codAllowed" });
    cod.checked = v.cod_allowed !== false;
    var active = el("input", { type: "checkbox", name: "isActive" });
    active.checked = v.is_active !== false;
    return [
      field("SKU", input("sku", v.sku, { required: "required", placeholder: "e.g. KHAND-500G" })),
      field("Size label", input("label", v.label, { required: "required", placeholder: "e.g. 500g" })),
      field("Weight (grams, packed)", input("weightGrams", v.weight_grams, { required: "required", inputmode: "numeric" })),
      field("Price (₹, incl. GST)", input("price", v.price_paise ? v.price_paise / 100 : "", { required: "required" })),
      field("MRP (₹, optional)", input("mrp", v.mrp_paise ? v.mrp_paise / 100 : "")),
      field("Suggested wholesale price (₹, optional)", input("wholesale", v.wholesale_price_paise ? v.wholesale_price_paise / 100 : "")),
      field("Max per online order", input("maxPerOrder", v.max_per_order || 99)),
      field("Low-stock alert at", input("lowStockThreshold", v.low_stock_threshold || 0)),
      el("label", { class: "flex items-center gap-2 text-sm" }, [cod, "Cash on delivery allowed"]),
      el("label", { class: "flex items-center gap-2 text-sm" }, [active, "Available"]),
    ];
  }

  function variantBody(form) {
    var f = form.elements;
    function optionalPaise(value) { return value.trim() === "" ? null : rupeesToPaise(value); }
    return {
      sku: f.sku.value.trim().toUpperCase(), label: f.label.value.trim(), weightGrams: Number(f.weightGrams.value), pricePaise: rupeesToPaise(f.price.value),
      mrpPaise: optionalPaise(f.mrp.value), wholesalePricePaise: optionalPaise(f.wholesale.value), maxPerOrder: Number(f.maxPerOrder.value),
      lowStockThreshold: Number(f.lowStockThreshold.value), codAllowed: f.codAllowed.checked, isActive: f.isActive.checked,
    };
  }

  function variantForm(product) {
    var form = el("form", { class: "grid md:grid-cols-3 gap-3 mt-4 border-t border-primary/10 pt-4" }, variantFields(null).concat([
      el("div", {}, [el("button", { class: "bg-primary text-white rounded px-4 py-2 text-sm", text: "Add size" })]),
    ]));
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      api("POST", "/api/admin/products/" + product.id + "/variants", variantBody(form)).then(function () { message("Size added (stock starts at 0)."); products(); }).catch(fail);
    });
    return form;
  }

  function editVariant(v) {
    var view = mount;
    var form = el("form", { class: "grid md:grid-cols-3 gap-3" }, variantFields(v).concat([
      el("div", { class: "flex gap-2" }, [el("button", { class: "bg-primary text-white rounded px-4 py-2 text-sm", text: "Save" }), button("Back", products, "border border-primary/40 rounded px-4 py-2 text-sm")]),
    ]));
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      api("PUT", "/api/admin/variants/" + v.id, variantBody(form)).then(function () { message("Saved. New prices apply to new orders only."); products(); }).catch(fail);
    });
    view.replaceChildren(card("Edit " + v.sku, [form]));
  }

  /* ---------- wholesale ---------- */
  function wholesale() {
    var view = mount;
    Promise.all([api("GET", "/api/admin/enquiries"), api("GET", "/api/admin/quotations")]).then(function (results) {
      var enquiries = results[0].enquiries;
      var quotes = results[1].quotations;
      view.replaceChildren(
        card("Enquiries", [table(["Received", "From", "Need", "Message", "Status", ""], enquiries.map(function (e) {
          return [when(e.created_at), e.name + " · " + e.company + " · " + e.email + (e.phone ? " · " + e.phone : "") + (e.gstin ? " · GSTIN " + e.gstin : ""),
            e.requirement + " kg/month", e.message, e.status.replace(/_/g, " "),
            el("div", { class: "flex flex-col gap-1" }, [
              button("Draft quotation", function () { quoteEditor({ enquiryId: e.id, customerEmail: e.email, customerName: e.name, customerPhone: e.phone, companyName: e.company, gstin: e.gstin }); }),
              e.status !== "closed" ? button("Close", function () { api("PUT", "/api/admin/enquiries/" + e.id, { status: "closed", adminNote: e.admin_note }).then(wholesale).catch(fail); }, "border border-primary/40 rounded px-3 py-1 text-xs") : null,
            ])];
        }))]),
        card("Quotations", [
          button("New quotation", function () { quoteEditor({}); }),
          table(["Number", "Customer", "Total", "Status", "Valid until", "Order", ""], quotes.map(function (q) {
            var controls = [];
            if (q.status === "draft") {
              controls.push(button("Edit", function () {
                api("GET", "/api/admin/quotations/" + q.id).then(function (d) { quoteEditor(d.quotation, d.items); }).catch(fail);
              }, "border border-primary/40 rounded px-3 py-1 text-xs"));
              controls.push(button("Send", function () {
                var days = ask("Valid for how many days?", "14");
                if (days === null) return;
                api("POST", "/api/admin/quotations/" + q.id + "/send", { validDays: Number(days) }).then(function () { message("Quotation sent to " + q.customer_email + "."); wholesale(); }).catch(fail);
              }));
            }
            if (q.status === "draft" || q.status === "sent") {
              controls.push(button("Cancel", function () { api("POST", "/api/admin/quotations/" + q.id + "/cancel").then(wholesale).catch(fail); }, "border border-red-700 text-red-700 rounded px-3 py-1 text-xs"));
            }
            return [q.quote_number, q.customer_name + " · " + q.customer_email, money(q.total_paise), q.status, q.valid_until ? new Date(q.valid_until).toLocaleDateString("en-IN") : "",
              q.order_number ? link(q.order_number, "#orders/" + encodeURIComponent(q.order_number)) : "", el("div", { class: "flex gap-1" }, controls)];
          })),
        ])
      );
    }).catch(fail);
  }

  function quoteEditor(quote, items) {
    var view = mount;
    items = items || [];
    var lines = el("div", { class: "space-y-2" });
    function addLine(item) {
      item = item || {};
      var row = el("div", { class: "grid grid-cols-4 gap-2" }, [
        input("sku", item.sku, { placeholder: "SKU" }), input("quantity", item.quantity, { placeholder: "Quantity" }),
        input("unitPrice", item.unit_price_paise ? item.unit_price_paise / 100 : "", { placeholder: "Unit price ₹" }),
        button("Remove", function () { row.remove(); }, "border border-primary/40 rounded px-2 text-xs"),
      ]);
      lines.appendChild(row);
    }
    (items.length ? items : [{}]).forEach(addLine);
    var methodsRazorpay = el("input", { type: "checkbox" });
    var methodsBank = el("input", { type: "checkbox" });
    var methods = quote.payment_methods || ["razorpay", "bank_transfer"];
    methodsRazorpay.checked = methods.includes("razorpay");
    methodsBank.checked = methods.includes("bank_transfer");
    var notes = el("textarea", { rows: "2", class: "w-full rounded border border-outline/50 p-2 text-sm" });
    notes.value = quote.notes || "";
    var terms = el("textarea", { rows: "3", class: "w-full rounded border border-outline/50 p-2 text-sm" });
    terms.value = quote.terms || "";
    var f = {
      email: input("email", quote.customer_email || quote.customerEmail), name: input("name", quote.customer_name || quote.customerName),
      phone: input("phone", quote.customer_phone || quote.customerPhone), company: input("company", quote.company_name || quote.companyName),
      gstin: input("gstin", quote.gstin), shipping: input("shipping", quote.shipping_paise ? quote.shipping_paise / 100 : 0),
    };
    var save = button(quote.id ? "Save draft" : "Create draft", function () {
      var body = {
        enquiryId: quote.enquiryId || quote.enquiry_id || undefined,
        customerEmail: f.email.value, customerName: f.name.value, customerPhone: f.phone.value, companyName: f.company.value, gstin: f.gstin.value,
        shippingPaise: rupeesToPaise(f.shipping.value || "0"), notes: notes.value, terms: terms.value,
        paymentMethods: [methodsRazorpay.checked && "razorpay", methodsBank.checked && "bank_transfer"].filter(Boolean),
        items: Array.from(lines.children).map(function (row) {
          var inputs = row.querySelectorAll("input");
          return { sku: inputs[0].value.trim(), quantity: Number(inputs[1].value), unitPricePaise: rupeesToPaise(inputs[2].value) };
        }).filter(function (i) { return i.sku; }),
      };
      api(quote.id ? "PUT" : "POST", "/api/admin/quotations" + (quote.id ? "/" + quote.id : ""), body).then(function () { message("Draft saved. Send it from the quotations list."); wholesale(); }).catch(fail);
    });
    view.replaceChildren(card(quote.quote_number ? "Edit " + quote.quote_number : "New quotation", [
      el("div", { class: "grid md:grid-cols-3 gap-3 mb-4" }, [field("Customer email", f.email), field("Customer name", f.name), field("Phone", f.phone), field("Company", f.company), field("GSTIN", f.gstin), field("Shipping (₹)", f.shipping)]),
      el("p", { class: "font-semibold text-sm mb-2", text: "Items (SKU, quantity, unit price in ₹)" }), lines,
      button("Add item", function () { addLine({}); }, "border border-primary/40 rounded px-3 py-1 text-xs mt-2"),
      el("div", { class: "flex gap-4 my-3 text-sm" }, [el("label", { class: "flex gap-2" }, [methodsRazorpay, "Online payment"]), el("label", { class: "flex gap-2" }, [methodsBank, "Bank transfer"])]),
      field("Notes for the customer", notes), field("Terms", terms),
      el("div", { class: "flex gap-2 mt-3" }, [save, button("Back", wholesale, "border border-primary/40 rounded px-3 py-1 text-sm")]),
    ]));
  }

  /* ---------- customers ---------- */
  function customers() {
    var view = mount;
    var search = input("q", "", { placeholder: "Email, name or phone" });
    var results = el("div");
    function load() {
      api("GET", "/api/admin/customers?q=" + encodeURIComponent(search.value)).then(function (data) {
        results.replaceChildren(table(["Customer", "Type", "Role", "Orders", "Status", ""], data.customers.map(function (c) {
          var controls = [];
          if (isAdmin && c.id !== me.id) {
            var role = el("select", { class: "rounded border p-1 text-xs" }, ["customer", "staff", "admin"].map(function (r) { return el("option", { value: r, text: r }); }));
            role.value = c.role;
            role.addEventListener("change", function () {
              if (!window.confirm("Change " + c.email + " to " + role.value + "?")) { role.value = c.role; return; }
              api("PUT", "/api/admin/customers/" + c.id, { role: role.value }).then(function () { message("Role updated."); load(); }).catch(function (e) { role.value = c.role; fail(e); });
            });
            controls.push(role, button(c.disabled_at ? "Enable" : "Disable", function () {
              api("PUT", "/api/admin/customers/" + c.id, { disabled: !c.disabled_at }).then(load).catch(fail);
            }, "border border-primary/40 rounded px-2 py-1 text-xs"));
          }
          return [c.name + " · " + c.email + (c.phone ? " · " + c.phone : ""), c.customer_type + (c.company_name ? " · " + c.company_name : "") + (c.gstin ? " · " + c.gstin : ""),
            c.role, String(c.order_count), (c.disabled_at ? "disabled" : "active") + (c.email_verified_at ? "" : " · email unconfirmed"), el("div", { class: "flex gap-2" }, controls)];
        })));
      }).catch(fail);
    }
    view.replaceChildren(card("Customers", [el("form", { class: "flex gap-3 mb-4", onsubmit: function (e) { e.preventDefault(); load(); } }, [search, button("Search", load)]), results]));
    load();
  }

  /* ---------- settings ---------- */
  var settingLabels = {
    business: "Business details (shown on the website and invoices)", checkout: "Checkout, delivery fees and cash on delivery (amounts in paise: ₹1 = 100)",
    bankTransfer: "Bank transfer details for wholesale orders", wholesale: "Wholesale quotations", shipping: "Shipping and packaging",
    notifications: "Notifications", policies: "Policies shown on the website (written or approved by you)",
  };
  function settings() {
    var view = mount;
    api("GET", "/api/admin/settings").then(function (data) {
      var children = [];
      if (data.missingBusinessDetails.length) children.push(el("p", { class: "mb-4 text-sm text-red-700", text: "Still needed before launch: " + data.missingBusinessDetails.join(", ") }));
      Object.keys(data.settings).forEach(function (group) {
        var values = data.settings[group];
        var controls = Object.keys(values).map(function (key) {
          var value = values[key];
          var control;
          if (typeof value === "boolean") {
            control = el("input", { type: "checkbox", name: key });
            control.checked = value;
            return el("label", { class: "flex items-center gap-2 text-sm" }, [control, key]);
          }
          if (group === "policies" || key === "defaultTerms" || key === "registeredAddress") {
            control = el("textarea", { name: key, rows: group === "policies" ? "8" : "3", class: "w-full rounded border border-outline/50 p-2 text-sm" });
            control.value = value;
          } else {
            control = input(key, value, typeof value === "number" ? { inputmode: "numeric" } : {});
          }
          return el("div", { class: group === "policies" ? "md:col-span-2" : "" }, [field(key, control)]);
        });
        var form = el("form", { class: "grid md:grid-cols-2 gap-3" }, controls.concat([el("div", {}, [el("button", { class: "bg-primary text-white rounded px-4 py-2 text-sm", text: "Save" })])]));
        form.addEventListener("submit", function (event) {
          event.preventDefault();
          var body = {};
          Object.keys(values).forEach(function (key) {
            var control = form.elements[key];
            body[key] = typeof values[key] === "boolean" ? control.checked : typeof values[key] === "number" ? Number(control.value) : control.value;
          });
          api("PUT", "/api/admin/settings/" + group, body).then(function () { message("Saved."); settings(); }).catch(fail);
        });
        children.push(card(settingLabels[group] || group, [form]));
      });
      view.replaceChildren.apply(view, children);
    }).catch(fail);
  }

  /* ---------- start ---------- */
  api("GET", "/api/auth/me").then(function (data) {
    if (!data.user || (data.user.role !== "admin" && data.user.role !== "staff")) {
      root.replaceChildren(el("p", {}, ["This page is for UP Mithas staff. ", el("a", { href: "account.html", class: "underline", text: "Sign in with a staff account" })]));
      return;
    }
    me = data.user;
    isAdmin = me.role === "admin";
    document.getElementById("admin-user").textContent = me.email + " (" + me.role + ")";
    var nav = document.getElementById("admin-tabs");
    tabs.forEach(function (t) {
      if (t[2] && !isAdmin) return;
      nav.appendChild(el("a", { href: "#" + t[0], "data-tab": t[0], text: t[1] }));
    });
    window.addEventListener("hashchange", route);
    route();
  }).catch(fail);
})();
