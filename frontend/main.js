/* UP Mithas - shared site behaviour */
(function () {
  "use strict";

  var CART_KEY = "upmithas_cart";
  var catalogue = null; // products from /api/products, when loaded

  /* ---------- Small helpers ---------- */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  // Only same-site relative image paths such as "images/gud.png", or https URLs.
  function isSafeImagePath(value) {
    if (typeof value !== "string") return false;
    if (/^https:\/\/[^\s"'<>]+$/.test(value)) return true;
    return /^[A-Za-z0-9_\-./]+$/.test(value) && value.indexOf("..") === -1 && value.charAt(0) !== "/";
  }

  function rupees(amount) {
    return "₹" + Number(amount).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  }

  function paise(amount) {
    return rupees(amount / 100);
  }

  function api(url, options) {
    return fetch(url, options || {}).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok) {
          var error = new Error(data.error || "Something went wrong. Please try again.");
          error.status = response.status;
          throw error;
        }
        return data;
      });
    });
  }

  function postJson(url, body) {
    return api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  }

  /* ---------- Cart helpers ---------- */
  function getCart() {
    try {
      var raw = localStorage.getItem(CART_KEY);
      var cart = raw ? JSON.parse(raw) : [];
      return Array.isArray(cart) ? cart : [];
    } catch (e) {
      return [];
    }
  }

  function saveCart(cart) {
    localStorage.setItem(CART_KEY, JSON.stringify(cart));
    renderCartBadge();
    renderCartDrawer();
  }

  function sameLine(a, b) {
    if (a.sku && b.sku) return a.sku === b.sku;
    return a.name === b.name && a.size === b.size;
  }

  function addToCart(item) {
    var cart = getCart();
    var existing = cart.find(function (i) { return sameLine(i, item); });
    if (existing) {
      existing.qty += 1;
    } else {
      var line = { name: item.name, price: item.price, size: item.size || "", image: item.image || "", qty: 1 };
      if (item.sku) line.sku = item.sku;
      cart.push(line);
    }
    saveCart(cart);
    openCart();
    showToast(item.name + " added to cart");
  }

  function removeFromCart(index) {
    var cart = getCart();
    cart.splice(index, 1);
    saveCart(cart);
  }

  function changeQty(index, delta) {
    var cart = getCart();
    if (!cart[index]) return;
    cart[index].qty += delta;
    if (cart[index].qty <= 0) cart.splice(index, 1);
    saveCart(cart);
  }

  function cartCount() {
    return getCart().reduce(function (sum, i) { return sum + i.qty; }, 0);
  }

  function cartTotal() {
    return getCart().reduce(function (sum, i) { return sum + i.qty * i.price; }, 0);
  }

  // Lines sent to the server: SKU when known (prices are always set server-side).
  function cartForServer() {
    return getCart().map(function (item) {
      return item.sku ? { sku: item.sku, qty: item.qty } : { name: item.name, size: item.size, qty: item.qty };
    });
  }

  // Refreshes cart prices and SKUs from the live catalogue.
  function syncCartWithCatalogue() {
    if (!catalogue) return;
    var cart = getCart();
    var changed = false;
    cart.forEach(function (item) {
      catalogue.forEach(function (product) {
        product.variants.forEach(function (variant) {
          var match = item.sku ? item.sku === variant.sku : product.name === item.name && (item.size === "" || item.size === variant.size);
          if (match && (item.price !== variant.price || item.sku !== variant.sku)) {
            item.price = variant.price;
            item.sku = variant.sku;
            item.size = variant.size;
            changed = true;
          }
        });
      });
    });
    if (changed) saveCart(cart);
  }

  function renderCartBadge() {
    var count = cartCount();
    document.querySelectorAll(".cart-count").forEach(function (b) {
      b.textContent = count;
      b.classList.toggle("hidden", count === 0);
    });
  }

  function renderCartDrawer() {
    var body = document.getElementById("cart-items");
    var totalEl = document.getElementById("cart-total");
    var emptyEl = document.getElementById("cart-empty");
    if (!body) return;

    var cart = getCart();
    body.innerHTML = "";

    if (cart.length === 0) {
      if (emptyEl) emptyEl.classList.remove("hidden");
    } else {
      if (emptyEl) emptyEl.classList.add("hidden");
      // Built with DOM APIs (not innerHTML) because cart data comes from
      // localStorage and must never be interpreted as HTML.
      cart.forEach(function (item, index) {
        var row = el("div", "flex gap-4 py-4 border-b border-primary/10");

        var thumb = el("div", "w-16 h-16 rounded bg-surface-container overflow-hidden shrink-0");
        if (isSafeImagePath(item.image) && !/^https:/.test(item.image)) {
          var img = el("img", "w-full h-full object-cover");
          img.src = item.image;
          img.alt = String(item.name || "");
          thumb.appendChild(img);
        }
        row.appendChild(thumb);

        var details = el("div", "flex-grow");
        var header = el("div", "flex justify-between gap-2");
        header.appendChild(el("h4", "font-headline-sm text-[15px] text-primary leading-tight", item.name));
        var remove = el("button", "text-outline hover:text-error transition-colors");
        remove.type = "button";
        remove.setAttribute("data-remove", index);
        remove.setAttribute("aria-label", "Remove " + item.name);
        remove.appendChild(el("span", "material-symbols-outlined text-[18px]", "close"));
        header.appendChild(remove);
        details.appendChild(header);
        if (item.size) details.appendChild(el("p", "text-xs text-on-surface-variant mt-0.5", item.size));

        var footer = el("div", "flex items-center justify-between mt-2");
        var stepper = el("div", "flex items-center gap-2 border border-outline/50 rounded");
        var dec = el("button", "w-7 h-7 flex items-center justify-center text-primary hover:bg-surface-container", "-");
        dec.type = "button";
        dec.setAttribute("data-dec", index);
        dec.setAttribute("aria-label", "Decrease quantity");
        var inc = el("button", "w-7 h-7 flex items-center justify-center text-primary hover:bg-surface-container", "+");
        inc.type = "button";
        inc.setAttribute("data-inc", index);
        inc.setAttribute("aria-label", "Increase quantity");
        stepper.append(dec, el("span", "text-sm w-5 text-center", item.qty), inc);
        footer.append(stepper, el("span", "font-semibold text-secondary", "₹" + item.qty * item.price));
        details.appendChild(footer);

        row.appendChild(details);
        body.appendChild(row);
      });
    }

    if (totalEl) totalEl.textContent = "₹" + cartTotal();
    var checkoutTotal = document.getElementById("checkout-total");
    if (checkoutTotal && !checkoutTotal.getAttribute("data-quoted")) checkoutTotal.textContent = "₹" + cartTotal();
  }

  function openCart() {
    var drawer = document.getElementById("cart-drawer");
    var overlay = document.getElementById("cart-overlay");
    if (!drawer || !overlay) return;
    overlay.classList.remove("hidden", "opacity-0", "pointer-events-none");
    drawer.classList.remove("translate-x-full");
    document.body.classList.add("overflow-hidden");
  }

  function closeCart() {
    var drawer = document.getElementById("cart-drawer");
    var overlay = document.getElementById("cart-overlay");
    if (!drawer || !overlay) return;
    overlay.classList.add("opacity-0", "pointer-events-none");
    drawer.classList.add("translate-x-full");
    document.body.classList.remove("overflow-hidden");
    setTimeout(function () { overlay.classList.add("hidden"); }, 300);
  }

  function showCartView() {
    var cartView = document.getElementById("cart-view");
    var checkoutForm = document.getElementById("checkout-form");
    var title = document.getElementById("cart-title");
    if (cartView) cartView.classList.remove("hidden");
    if (checkoutForm) checkoutForm.classList.add("hidden");
    if (title) title.textContent = "Your Cart";
  }

  function showCheckoutView() {
    var cartView = document.getElementById("cart-view");
    var checkoutForm = document.getElementById("checkout-form");
    var title = document.getElementById("cart-title");
    if (cartView) cartView.classList.add("hidden");
    if (checkoutForm) checkoutForm.classList.remove("hidden");
    if (title) title.textContent = "Checkout";
  }

  function orderPageUrl(orderNumber, token) {
    return "order.html?number=" + encodeURIComponent(orderNumber) + "&token=" + encodeURIComponent(token);
  }

  /* ---------- Checkout ---------- */
  function initCheckout() {
    var checkoutBtn = document.getElementById("checkout-btn");
    var checkoutForm = document.getElementById("checkout-form");
    var sameBilling = document.getElementById("same-billing-address");
    var billingFields = document.getElementById("billing-address-fields");
    var payBtn = document.getElementById("pay-btn");
    if (!checkoutBtn || !checkoutForm || !sameBilling || !billingFields || !payBtn) return;

    var extras = buildCheckoutExtras(checkoutForm);
    var latestQuote = null;
    var quoteTimer;

    function selectedPaymentMethod() {
      var checked = checkoutForm.querySelector("input[name='paymentMethod']:checked");
      return checked ? checked.value : "razorpay";
    }

    function updateSummary() {
      var total = document.getElementById("checkout-total");
      if (!latestQuote) return;
      var cod = selectedPaymentMethod() === "cod";
      var shipping = latestQuote.shipping;
      var codFee = cod ? latestQuote.cod.fee : 0;
      extras.summary.replaceChildren();
      function line(label, value) {
        var row = el("div", "flex justify-between text-sm text-on-surface-variant");
        row.append(el("span", "", label), el("span", "", value));
        extras.summary.appendChild(row);
      }
      line("Items", paise(latestQuote.subtotal));
      line("Delivery", shipping ? paise(shipping) : "Free");
      if (codFee) line("Cash on delivery fee", paise(codFee));
      if (latestQuote.tax && latestQuote.pricesIncludeGst) line("Includes GST", paise(latestQuote.tax));
      if (total) {
        total.setAttribute("data-quoted", "1");
        total.textContent = paise(latestQuote.subtotal + shipping + codFee);
      }
      var codOption = extras.codInput;
      codOption.disabled = !latestQuote.cod.available;
      extras.codNote.textContent = latestQuote.cod.available ? "" : latestQuote.cod.reason;
      if (!latestQuote.cod.available && codOption.checked) extras.onlineInput.checked = true;
      extras.onlineInput.disabled = !latestQuote.onlinePaymentAvailable;
      extras.onlineNote.textContent = latestQuote.onlinePaymentAvailable ? "" : "Online payment is not available at the moment.";
      if (!latestQuote.onlinePaymentAvailable && latestQuote.cod.available) codOption.checked = true;
      extras.delivery.textContent = latestQuote.delivery.checked
        ? latestQuote.delivery.serviceable
          ? "We deliver to this PIN code" + (latestQuote.delivery.estimatedDays ? " (usually within " + latestQuote.delivery.estimatedDays + " days)." : ".")
          : "Sorry, we cannot deliver to this PIN code yet."
        : "";
    }

    function refreshQuote() {
      if (cartCount() === 0) return;
      var postalCode = (checkoutForm.elements.postalCode.value || "").trim();
      postJson("/api/orders/quote", { items: cartForServer(), postalCode: /^[1-9][0-9]{5}$/.test(postalCode) ? postalCode : "" })
        .then(function (quote) {
          latestQuote = quote;
          updateSummary();
        })
        .catch(function (error) {
          extras.delivery.textContent = error.message;
        });
    }

    function scheduleQuote() {
      window.clearTimeout(quoteTimer);
      quoteTimer = window.setTimeout(refreshQuote, 400);
    }

    function setupPostalLookup(postalInput, cityInput, stateInput, cityList, status) {
      var timer;
      var controller;
      var lastAutofilledCity = "";
      var lastAutofilledState = "";

      postalInput.addEventListener("input", function () {
        window.clearTimeout(timer);
        if (controller) controller.abort();
        var postalCode = postalInput.value.trim();

        if (lastAutofilledCity && cityInput.value === lastAutofilledCity) cityInput.value = "";
        if (lastAutofilledState && stateInput.value === lastAutofilledState) stateInput.value = "";
        lastAutofilledCity = "";
        lastAutofilledState = "";
        cityList.replaceChildren();
        status.textContent = "";

        if (!/^[0-9]{6}$/.test(postalCode)) return;

        status.textContent = "Looking up PIN code...";
        timer = window.setTimeout(function () {
          controller = new AbortController();
          fetch("/api/postal-codes/" + postalCode, { signal: controller.signal })
            .then(function (response) {
              return response.json().then(function (body) {
                if (!response.ok) throw new Error(body.error || "Could not look up this PIN code.");
                return body;
              });
            })
            .then(function (body) {
              if (postalInput.value.trim() !== postalCode) return;
              var locations = body.locations;
              if (!Array.isArray(locations) || locations.length === 0) throw new Error("No matching postal areas were found.");
              var cities = Array.from(new Set(locations.map(function (l) { return l.city; }).filter(Boolean)));
              var states = Array.from(new Set(locations.map(function (l) { return l.state; }).filter(Boolean)));
              cities.forEach(function (city) {
                var option = document.createElement("option");
                option.value = city;
                cityList.appendChild(option);
              });
              if (cities.length === 1) {
                cityInput.value = cities[0];
                lastAutofilledCity = cities[0];
              }
              var availableStates = Array.from(stateInput.options).map(function (option) { return option.value; });
              var matchingStates = states.filter(function (state) { return availableStates.includes(state); });
              if (matchingStates.length === 1) {
                stateInput.value = matchingStates[0];
                lastAutofilledState = matchingStates[0];
              }
              if (cities.length > 1) status.textContent = "Choose a city or district from the suggestions.";
              else if (matchingStates.length !== 1) status.textContent = "Choose the matching state / UT from the list.";
              else status.textContent = "City and state filled from this PIN code. You can edit them.";
            })
            .catch(function (error) {
              if (error.name === "AbortError" || postalInput.value.trim() !== postalCode) return;
              status.textContent = error.message + " Enter the city and state / UT manually.";
            });
        }, 300);
      });
    }

    setupPostalLookup(checkoutForm.elements.postalCode, checkoutForm.elements.city, checkoutForm.elements.state,
      document.getElementById("checkout-cities"), document.getElementById("postal-code-status"));
    setupPostalLookup(checkoutForm.elements.billingPostalCode, checkoutForm.elements.billingCity, checkoutForm.elements.billingState,
      document.getElementById("billing-cities"), document.getElementById("billing-postal-code-status"));
    checkoutForm.elements.postalCode.addEventListener("input", scheduleQuote);
    checkoutForm.addEventListener("change", function (event) {
      if (event.target && event.target.name === "paymentMethod") updateSummary();
    });

    checkoutBtn.addEventListener("click", function () {
      if (cartCount() === 0) {
        showToast("Your cart is empty");
        return;
      }
      showCheckoutView();
      prefillFromAccount(checkoutForm, extras);
      refreshQuote();
    });

    var backBtn = document.getElementById("back-to-cart");
    if (backBtn) backBtn.addEventListener("click", showCartView);

    function updateBillingFields() {
      var inputs = billingFields.querySelectorAll("input, textarea, select");
      billingFields.classList.toggle("hidden", sameBilling.checked);
      inputs.forEach(function (input) { input.required = !sameBilling.checked; });
    }
    sameBilling.addEventListener("change", updateBillingFields);
    updateBillingFields();

    function finish(orderNumber, token, message) {
      saveCart([]);
      checkoutForm.reset();
      updateBillingFields();
      showToast(message);
      window.location.href = orderPageUrl(orderNumber, token);
    }

    checkoutForm.addEventListener("submit", function (event) {
      event.preventDefault();
      if (cartCount() === 0) {
        showToast("Your cart is empty");
        showCartView();
        return;
      }
      var paymentMethod = selectedPaymentMethod();
      if (paymentMethod === "razorpay" && typeof window.Razorpay !== "function") {
        showToast("Payment service is unavailable. Please try again later.");
        return;
      }

      var formData = new FormData(checkoutForm);
      var deliveryAddress = {
        name: formData.get("name"),
        email: formData.get("email"),
        phone: formData.get("phone"),
        address: formData.get("address"),
        city: formData.get("city"),
        state: formData.get("state"),
        postalCode: formData.get("postalCode"),
      };
      var billingAddress = sameBilling.checked
        ? deliveryAddress
        : {
            name: deliveryAddress.name,
            email: deliveryAddress.email,
            phone: deliveryAddress.phone,
            address: formData.get("billingAddress"),
            city: formData.get("billingCity"),
            state: formData.get("billingState"),
            postalCode: formData.get("billingPostalCode"),
          };

      payBtn.disabled = true;
      payBtn.textContent = paymentMethod === "cod" ? "Placing your order..." : "Preparing secure payment...";

      postJson("/api/orders/create", {
        items: cartForServer(),
        deliveryAddress: deliveryAddress,
        billingAddress: billingAddress,
        paymentMethod: paymentMethod,
      })
        .then(function (order) {
          if (order.paymentMethod === "cod") {
            finish(order.orderNumber, order.accessToken, "Order placed. Pay when it arrives.");
            return;
          }
          openRazorpay(order, deliveryAddress, function () {
            finish(order.orderNumber, order.accessToken, "Payment successful. Your order has been placed.");
          }, function () {
            // Unpaid: the order page lets the customer pay again or cancel.
            saveCart([]);
            window.location.href = orderPageUrl(order.orderNumber, order.accessToken);
          });
        })
        .catch(function (error) {
          showToast(error.message || "Could not start checkout. Please try again.");
          if (error.status === 409) syncCartWithCatalogue();
        })
        .finally(function () {
          payBtn.disabled = false;
          payBtn.textContent = "Place order";
        });
    });
    payBtn.textContent = "Place order";
  }

  // Opens Razorpay Checkout and verifies the payment with the server.
  function openRazorpay(order, contact, onPaid, onUnpaid) {
    var payment = new window.Razorpay({
      key: order.keyId,
      amount: order.amount,
      currency: order.currency,
      name: "UP Mithas",
      description: "Order " + order.orderNumber,
      order_id: order.orderId,
      prefill: { name: contact.name, email: contact.email, contact: contact.phone },
      theme: { color: "#421904" },
      handler: function (paymentResponse) {
        postJson("/api/orders/verify", {
          orderId: order.orderId,
          paymentId: paymentResponse.razorpay_payment_id,
          signature: paymentResponse.razorpay_signature,
        })
          .then(onPaid)
          .catch(function (error) {
            showToast(error.message || "Payment verification failed. Contact support before retrying.");
            onUnpaid();
          });
      },
      modal: {
        ondismiss: function () {
          showToast("Payment was not completed. You can pay from your order page.");
          setTimeout(onUnpaid, 1200);
        },
      },
    });
    payment.on("payment.failed", function () {
      showToast("Payment failed. You can try again.");
    });
    payment.open();
  }
  window.UPMithasPay = openRazorpay;

  // Adds payment choice, totals and saved addresses to the checkout form.
  function buildCheckoutExtras(form) {
    var anchor = document.getElementById("checkout-total");
    var totalRow = anchor ? anchor.parentElement : null;

    var saved = el("label", "hidden block text-sm font-medium text-on-surface");
    saved.appendChild(document.createTextNode("Saved address"));
    var savedSelect = el("select", "mt-1 w-full rounded border border-outline/50 bg-white p-3");
    savedSelect.setAttribute("aria-label", "Saved address");
    saved.appendChild(savedSelect);
    form.insertBefore(saved, form.children[1] || null);

    var box = el("fieldset", "space-y-2 border-t border-primary/15 pt-4");
    box.appendChild(el("legend", "font-headline-sm text-primary mb-2", "Payment"));
    function option(value, label) {
      var wrap = el("label", "flex items-start gap-2 text-sm text-on-surface");
      var input = el("input", "mt-1 text-primary focus:ring-primary");
      input.type = "radio";
      input.name = "paymentMethod";
      input.value = value;
      var text = el("span", "");
      text.appendChild(el("span", "block", label));
      var note = el("span", "block text-xs text-on-surface-variant");
      text.appendChild(note);
      wrap.append(input, text);
      box.appendChild(wrap);
      return { input: input, note: note };
    }
    var online = option("razorpay", "Pay online (UPI, cards, net banking)");
    var cod = option("cod", "Cash on delivery");
    online.input.checked = true;
    var delivery = el("p", "text-xs text-on-surface-variant");
    delivery.setAttribute("aria-live", "polite");
    var summary = el("div", "space-y-1");
    if (totalRow) {
      form.insertBefore(box, totalRow);
      form.insertBefore(delivery, totalRow);
      form.insertBefore(summary, totalRow);
    } else {
      form.appendChild(box);
    }
    return {
      savedWrap: saved, savedSelect: savedSelect, onlineInput: online.input, onlineNote: online.note,
      codInput: cod.input, codNote: cod.note, delivery: delivery, summary: summary,
    };
  }

  function prefillFromAccount(form, extras) {
    if (form.getAttribute("data-prefilled")) return;
    form.setAttribute("data-prefilled", "1");
    api("/api/auth/me").then(function (data) {
      if (!data.user) return;
      if (!form.elements.name.value) form.elements.name.value = data.user.name;
      if (!form.elements.email.value) form.elements.email.value = data.user.email;
      if (!form.elements.phone.value) form.elements.phone.value = data.user.phone || "";
      return api("/api/account/addresses").then(function (result) {
        if (!result.addresses.length) return;
        extras.savedSelect.replaceChildren();
        extras.savedSelect.appendChild(new Option("Enter a new address", ""));
        result.addresses.forEach(function (a) {
          extras.savedSelect.appendChild(new Option((a.label ? a.label + ": " : "") + a.line1 + ", " + a.city + " " + a.postalCode, String(a.id)));
        });
        extras.savedWrap.classList.remove("hidden");
        function apply(address) {
          form.elements.name.value = address.name;
          form.elements.phone.value = address.phone;
          form.elements.address.value = address.line1 + (address.line2 ? ", " + address.line2 : "");
          form.elements.city.value = address.city;
          form.elements.state.value = address.state;
          form.elements.postalCode.value = address.postalCode;
          form.elements.postalCode.dispatchEvent(new Event("input", { bubbles: true }));
        }
        extras.savedSelect.addEventListener("change", function () {
          var chosen = result.addresses.find(function (a) { return String(a.id) === extras.savedSelect.value; });
          if (chosen) apply(chosen);
        });
        var preferred = result.addresses.find(function (a) { return a.isDefault; });
        if (preferred && !form.elements.address.value) {
          extras.savedSelect.value = String(preferred.id);
          apply(preferred);
        }
      });
    }).catch(function () {});
  }

  /* ---------- Toast ---------- */
  var toastTimer;
  function showToast(message) {
    var toast = document.getElementById("toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.remove("translate-y-24", "opacity-0");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.classList.add("translate-y-24", "opacity-0"); }, 3200);
  }
  window.UPMithasToast = showToast;

  /* ---------- Catalogue from the server ---------- */
  function productCard(product) {
    var card = el("article", "bg-white border border-primary/15 rounded-lg overflow-hidden group flex flex-col transition-all hover:border-primary/30");
    card.setAttribute("data-category", product.category);
    card.setAttribute("data-name", product.name);
    var image = product.images[0];
    if (image) card.setAttribute("data-image", image.url);

    var media = el("div", "aspect-square bg-surface-container overflow-hidden");
    if (image && isSafeImagePath(image.url)) {
      var img = el("img", "w-full h-full object-cover group-hover:scale-105 transition-transform duration-500");
      img.src = image.url;
      img.alt = image.alt || product.name;
      img.loading = "lazy";
      media.appendChild(img);
    }
    card.appendChild(media);

    var body = el("div", "p-6 flex flex-col flex-grow text-center");
    if (product.categoryName) body.appendChild(el("p", "text-xs uppercase tracking-wider text-on-surface-variant mb-1", product.categoryName));
    var title = el("h3", "font-headline-sm text-headline-sm text-primary mb-2");
    var titleLink = el("a", "hover:text-secondary", product.name);
    titleLink.href = "product.html?slug=" + encodeURIComponent(product.slug);
    title.appendChild(titleLink);
    body.appendChild(title);
    if (product.shortDescription) body.appendChild(el("p", "text-sm text-on-surface-variant mb-4 flex-grow", product.shortDescription));

    var first = product.variants.find(function (v) { return v.inStock; }) || product.variants[0];
    var sizes = el("div", "flex justify-center flex-wrap gap-2 mb-4");
    sizes.setAttribute("data-size-group", "");
    sizes.setAttribute("data-selected-size", first.size);
    product.variants.forEach(function (variant) {
      var button = el("button", "px-3 py-1 text-sm rounded border " + (variant === first ? "border-primary text-primary bg-primary/5" : "border-outline"), variant.size);
      button.type = "button";
      button.setAttribute("data-size", variant.size);
      button.setAttribute("data-price", variant.price);
      button.setAttribute("data-sku", variant.sku);
      button.setAttribute("data-in-stock", variant.inStock ? "1" : "0");
      sizes.appendChild(button);
    });
    body.appendChild(sizes);

    var price = el("div", "font-headline-sm text-headline-sm text-secondary mb-4", rupees(first.price));
    price.setAttribute("data-price-display", "");
    body.appendChild(price);
    var add = el("button", "w-full bg-primary text-on-primary py-3 rounded hover:bg-secondary transition-colors font-label-md text-label-md uppercase tracking-wider disabled:opacity-50 disabled:cursor-not-allowed", first.inStock ? "Add to Cart" : "Out of stock");
    add.type = "button";
    add.setAttribute("data-add-to-cart", "");
    add.disabled = !first.inStock;
    body.appendChild(add);
    card.appendChild(body);
    return card;
  }

  function loadProducts() {
    var grid = document.getElementById("product-grid") || (document.querySelector(".filter-chip") && document.querySelector("article[data-category]") && document.querySelector("article[data-category]").parentElement);
    var featured = document.querySelectorAll("[data-category][data-name]");
    if (!grid && featured.length === 0 && !document.getElementById("cart-items")) return;

    fetch("/api/products")
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (!data || !Array.isArray(data.products) || data.products.length === 0) return;
        catalogue = data.products;
        syncCartWithCatalogue();
        if (grid) {
          grid.replaceChildren();
          catalogue.forEach(function (product) { grid.appendChild(productCard(product)); });
          initShopFilters();
          applySearch();
        } else {
          // Featured cards on other pages: link them to live prices and SKUs.
          featured.forEach(function (card) {
            var product = catalogue.find(function (p) { return p.name === card.getAttribute("data-name"); });
            if (!product) return;
            var variant = product.variants.find(function (v) { return v.inStock; }) || product.variants[0];
            card.setAttribute("data-sku", variant.sku);
            card.setAttribute("data-price", variant.price);
          });
        }
      })
      .catch(function () {
        // Keep the static cards if the catalogue cannot be loaded.
      });
  }

  /* ---------- Search (shop page) ---------- */
  var searchTerm = "";
  function initSearch() {
    var chips = document.querySelector(".filter-chip");
    if (!chips) return;
    var input = el("input", "w-full md:w-64 rounded-full border border-outline px-5 py-2 text-sm");
    input.type = "search";
    input.placeholder = "Search products";
    input.setAttribute("aria-label", "Search products");
    chips.parentElement.insertBefore(input, chips);
    input.addEventListener("input", function () {
      searchTerm = input.value.trim().toLowerCase();
      applySearch();
    });
  }

  function applySearch() {
    var active = document.querySelector(".filter-chip.active");
    var filter = active ? active.getAttribute("data-filter") : "all";
    document.querySelectorAll("article[data-category]").forEach(function (card) {
      var matchesFilter = filter === "all" || card.getAttribute("data-category") === filter;
      var matchesSearch = !searchTerm || (card.getAttribute("data-name") || "").toLowerCase().indexOf(searchTerm) !== -1;
      card.classList.toggle("hidden", !(matchesFilter && matchesSearch));
    });
  }

  /* ---------- Mobile menu ---------- */
  function initMobileMenu() {
    var btn = document.getElementById("mobile-menu-btn");
    var menu = document.getElementById("mobile-menu");
    if (!btn || !menu) return;
    btn.addEventListener("click", function () {
      var isOpen = !menu.classList.contains("hidden");
      menu.classList.toggle("hidden", isOpen);
      btn.querySelector(".material-symbols-outlined").textContent = isOpen ? "menu" : "close";
    });
  }

  /* ---------- Shop filters ---------- */
  var filtersBound = false;
  function initShopFilters() {
    var chips = document.querySelectorAll(".filter-chip");
    if (!chips.length || filtersBound) return;
    filtersBound = true;
    chips.forEach(function (chip) {
      chip.addEventListener("click", function () {
        chips.forEach(function (c) { c.classList.remove("active"); });
        chip.classList.add("active");
        applySearch();
      });
    });
  }

  /* ---------- Product size selector (Dynamic) ---------- */
  function initSizeSelectors() {
    document.body.addEventListener("click", function (e) {
      var opt = e.target.closest("[data-size]");
      if (!opt) return;
      var group = opt.closest("[data-size-group]");
      if (!group) return;

      group.querySelectorAll("[data-size]").forEach(function (o) {
        o.classList.remove("border-primary", "text-primary", "bg-primary/5");
        o.classList.add("border-outline");
      });
      opt.classList.remove("border-outline");
      opt.classList.add("border-primary", "text-primary", "bg-primary/5");
      group.setAttribute("data-selected-size", opt.getAttribute("data-size"));

      var card = group.closest("[data-category]");
      var priceAttr = opt.getAttribute("data-price");
      if (priceAttr) {
        var priceEl = card && card.querySelector("[data-price-display]");
        if (priceEl) priceEl.textContent = "₹" + priceAttr;
      }
      var add = card && card.querySelector("[data-add-to-cart]");
      if (add && opt.hasAttribute("data-in-stock")) {
        var inStock = opt.getAttribute("data-in-stock") === "1";
        add.disabled = !inStock;
        add.textContent = inStock ? "Add to Cart" : "Out of stock";
      }
    });
  }

  /* ---------- Add to cart buttons (Dynamic) ---------- */
  function initAddToCartButtons() {
    document.body.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-add-to-cart]");
      if (!btn || btn.disabled) return;

      var card = btn.closest("[data-category]") || document;
      var name = btn.getAttribute("data-name") || card.getAttribute("data-name");
      var price = parseFloat(btn.getAttribute("data-price") || card.getAttribute("data-price") || "0");
      var image = btn.getAttribute("data-image") || card.getAttribute("data-image") || "";
      var sizeGroup = card.querySelector ? card.querySelector("[data-size-group]") : null;
      var size = sizeGroup ? sizeGroup.getAttribute("data-selected-size") : "";
      var selected = sizeGroup ? sizeGroup.querySelector("[data-size='" + (window.CSS && CSS.escape ? CSS.escape(size) : size) + "']") : null;
      var sku = (selected && selected.getAttribute("data-sku")) || card.getAttribute("data-sku") || "";
      var priceDisplay = card.querySelector ? card.querySelector("[data-price-display]") : null;
      if (priceDisplay) price = parseFloat(priceDisplay.textContent.replace(/[^\d.]/g, "")) || price;

      var item = { name: name, price: price, size: size, image: image };
      if (sku) item.sku = sku;
      addToCart(item);
    });
  }

  /* ---------- Wholesale form ---------- */
  function initWholesaleForm() {
    var form = document.getElementById("wholesale-form");
    if (!form) return;
    var successEl = document.getElementById("form-success");

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var valid = true;
      form.querySelectorAll("[required]").forEach(function (field) {
        if (!field.value.trim()) {
          valid = false;
          field.classList.add("error");
        } else {
          field.classList.remove("error");
        }
      });
      var email = form.querySelector("#email");
      if (email && email.value && !/^\S+@\S+\.\S+$/.test(email.value)) {
        valid = false;
        email.classList.add("error");
      }
      if (!valid) {
        showToast("Please fill in all required fields");
        return;
      }

      var data = Object.fromEntries(new FormData(form).entries());
      var submitBtn = form.querySelector("button[type='submit']");
      if (submitBtn) submitBtn.disabled = true;

      fetch("/api/wholesale", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (result) {
            if (!res.ok) throw new Error(result.error || "Could not submit inquiry. Please try again.");
            return result;
          });
        })
        .then(function () {
          form.reset();
          if (successEl) {
            successEl.classList.remove("hidden");
            form.classList.add("hidden");
          } else {
            showToast("Inquiry submitted — we'll be in touch soon");
          }
        })
        .catch(function (err) {
          showToast(err && err.message && err.name !== "TypeError" ? err.message : "Could not reach the server. Please try again.");
        })
        .finally(function () {
          if (submitBtn) submitBtn.disabled = false;
        });
    });
  }

  /* ---------- Nav active state ---------- */
  function initActiveNav() {
    var path = window.location.pathname.split("/").pop() || "index.html";
    document.querySelectorAll(".nav-link").forEach(function (link) {
      if (link.getAttribute("href") === path) link.classList.add("active");
    });
  }

  /* ---------- Footer policy links ---------- */
  function initFooterLinks() {
    var footer = document.querySelector("footer");
    if (!footer || footer.querySelector("[data-policy-links]")) return;
    footer.querySelectorAll("a").forEach(function (a) {
      if (a.getAttribute("href") === "#" && /shipping/i.test(a.textContent)) a.setAttribute("href", "policy.html?page=shipping");
    });
    var row = el("nav", "max-w-container-max mx-auto px-margin-mobile md:px-margin-desktop pb-8 flex flex-wrap gap-x-6 gap-y-2 text-sm text-on-surface-variant");
    row.setAttribute("data-policy-links", "");
    row.setAttribute("aria-label", "Policies");
    [["privacy", "Privacy policy"], ["terms", "Terms & conditions"], ["shipping", "Shipping policy"], ["refunds", "Cancellations & refunds"], ["contact", "Contact us"]]
      .forEach(function (pair) {
        var link = el("a", "hover:text-secondary", pair[1]);
        link.href = "policy.html?page=" + pair[0];
        row.appendChild(link);
      });
    footer.appendChild(row);
  }

  /* ---------- Init ---------- */
  var started = false;
  document.addEventListener("DOMContentLoaded", function () {
    if (started) return; // initialise once, even if the event is seen twice
    started = true;
    initMobileMenu();
    initSearch();
    initShopFilters();
    initSizeSelectors();
    initAddToCartButtons();
    initWholesaleForm();
    initActiveNav();
    initFooterLinks();
    loadProducts();
    renderCartBadge();
    renderCartDrawer();

    document.querySelectorAll(".cart-btn").forEach(function (b) { b.addEventListener("click", openCart); });
    var closeBtn = document.getElementById("cart-close-btn");
    if (closeBtn) closeBtn.addEventListener("click", closeCart);
    var overlay = document.getElementById("cart-overlay");
    if (overlay) overlay.addEventListener("click", closeCart);

    document.body.addEventListener("click", function (e) {
      var dec = e.target.closest("[data-dec]");
      var inc = e.target.closest("[data-inc]");
      var rem = e.target.closest("[data-remove]");
      if (dec) changeQty(parseInt(dec.getAttribute("data-dec"), 10), -1);
      if (inc) changeQty(parseInt(inc.getAttribute("data-inc"), 10), 1);
      if (rem) removeFromCart(parseInt(rem.getAttribute("data-remove"), 10));
    });

    initCheckout();
  });
})();
