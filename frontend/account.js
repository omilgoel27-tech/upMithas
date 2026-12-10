(function () {
  "use strict";

  var authView = document.getElementById("auth-view");
  var resetView = document.getElementById("reset-view");
  var accountView = document.getElementById("account-view");
  var authForm = document.getElementById("auth-form");
  var profileForm = document.getElementById("profile-form");
  var addressForm = document.getElementById("address-form");
  var authError = document.getElementById("auth-error");
  var params = new URLSearchParams(window.location.search);
  var mode = "login";
  var currentUser = null;
  var savedAddresses = [];

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function money(paise) {
    return "₹" + (paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  }

  function request(url, options) {
    return fetch(url, options || {}).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
        return data;
      });
    });
  }

  function send(method, url, body) {
    return request(url, { method: method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  }

  function showMessage(element, message, isError) {
    element.textContent = message;
    element.classList.remove("hidden", "text-error", "text-green-700");
    element.classList.add(isError ? "text-error" : "text-green-700");
  }

  function notice(message, isError) {
    var box = document.getElementById("page-notice");
    box.textContent = message;
    box.classList.remove("hidden", "border-error", "text-error", "border-green-700", "text-green-700");
    box.classList.add(isError ? "border-error" : "border-green-700", isError ? "text-error" : "text-green-700");
  }

  function showOnly(view) {
    [authView, resetView, accountView].forEach(function (v) { v.classList.toggle("hidden", v !== view); });
  }

  function showLogin() {
    currentUser = null;
    showOnly(authView);
  }

  /* ---------- Signed-in account ---------- */
  function showAccount(user) {
    currentUser = user;
    showOnly(accountView);
    document.getElementById("verify-banner").classList.toggle("hidden", user.emailVerified);
    document.getElementById("admin-link").classList.toggle("hidden", !(user.role === "admin" || user.role === "staff"));
    ["name", "email", "phone", "customerType", "companyName", "gstin"].forEach(function (field) {
      profileForm.elements[field].value = user[field] || (field === "customerType" ? "individual" : "");
    });
    document.getElementById("business-fields").classList.toggle("hidden", profileForm.elements.customerType.value !== "business");
    document.getElementById("current-password-field").classList.toggle("hidden", !user.hasPassword);
    document.getElementById("password-submit").textContent = user.hasPassword ? "Change password" : "Set a password";
    loadOrders();
    loadAddresses();
    loadQuotes();
  }

  function loadOrders() {
    var list = document.getElementById("orders-list");
    request("/api/account/orders")
      .then(function (data) {
        list.replaceChildren();
        if (!data.orders.length) {
          list.appendChild(el("p", "text-on-surface-variant text-sm", "No orders yet. Your account orders will appear here."));
          return;
        }
        data.orders.forEach(function (order) {
          var card = el("a", "block rounded-lg border border-primary/10 p-4 hover:border-primary/40");
          card.href = "order.html?number=" + encodeURIComponent(order.orderNumber);
          var heading = el("div", "flex flex-wrap justify-between gap-2");
          heading.append(el("h3", "font-semibold text-primary", "Order " + order.orderNumber), el("span", "text-xs uppercase tracking-wide text-secondary", order.status.replace(/_/g, " ")));
          card.appendChild(heading);
          card.appendChild(el("p", "text-xs text-on-surface-variant mt-1", "Placed " + new Date(order.createdAt).toLocaleString("en-IN")));
          var items = el("ul", "my-3 space-y-1 text-sm");
          order.items.forEach(function (item) {
            items.appendChild(el("li", "", item.qty + " × " + item.name + (item.size ? " (" + item.size + ")" : "")));
          });
          card.appendChild(items);
          card.appendChild(el("p", "font-semibold text-primary", "Total: " + money(order.amount)));
          list.appendChild(card);
        });
      })
      .catch(function (error) {
        list.replaceChildren(el("p", "text-sm text-error", error.message));
      });
  }

  function loadAddresses() {
    var list = document.getElementById("addresses-list");
    request("/api/account/addresses").then(function (data) {
      savedAddresses = data.addresses;
      list.replaceChildren();
      if (!savedAddresses.length) list.appendChild(el("p", "text-sm text-on-surface-variant", "No saved addresses yet."));
      savedAddresses.forEach(function (a) {
        var card = el("div", "rounded-lg border border-primary/10 p-4 text-sm space-y-1");
        card.appendChild(el("p", "font-semibold text-primary", (a.label || "Address") + (a.isDefault ? " (default)" : "")));
        card.appendChild(el("p", "", a.name + ", " + a.phone));
        card.appendChild(el("p", "", a.line1 + (a.line2 ? ", " + a.line2 : "")));
        card.appendChild(el("p", "", a.city + ", " + a.state + " " + a.postalCode));
        var actions = el("div", "flex gap-4 pt-2");
        var edit = el("button", "text-secondary underline", "Edit");
        edit.type = "button";
        edit.addEventListener("click", function () { openAddressForm(a); });
        var remove = el("button", "text-error underline", "Delete");
        remove.type = "button";
        remove.addEventListener("click", function () {
          if (!window.confirm("Delete this address?")) return;
          send("DELETE", "/api/account/addresses/" + a.id).then(loadAddresses).catch(function (error) { window.alert(error.message); });
        });
        actions.append(edit, remove);
        card.appendChild(actions);
        list.appendChild(card);
      });
      loadQuotes();
    }).catch(function () {});
  }

  function openAddressForm(address) {
    addressForm.reset();
    addressForm.classList.remove("hidden");
    document.getElementById("address-message").classList.add("hidden");
    var a = address || { name: currentUser.name, phone: currentUser.phone };
    ["id", "label", "name", "phone", "line1", "line2", "city", "state", "postalCode"].forEach(function (field) {
      addressForm.elements[field].value = a[field] || "";
    });
    addressForm.elements.isDefault.checked = Boolean(a.isDefault);
    addressForm.elements.name.focus();
  }

  document.getElementById("add-address").addEventListener("click", function () { openAddressForm(null); });
  document.getElementById("address-cancel").addEventListener("click", function () { addressForm.classList.add("hidden"); });
  addressForm.addEventListener("submit", function (event) {
    event.preventDefault();
    var data = {};
    ["label", "name", "phone", "line1", "line2", "city", "state", "postalCode"].forEach(function (field) { data[field] = addressForm.elements[field].value; });
    data.isDefault = addressForm.elements.isDefault.checked;
    var id = addressForm.elements.id.value;
    send(id ? "PUT" : "POST", "/api/account/addresses" + (id ? "/" + id : ""), data)
      .then(function () {
        addressForm.classList.add("hidden");
        loadAddresses();
      })
      .catch(function (error) { showMessage(document.getElementById("address-message"), error.message, true); });
  });

  /* ---------- Quotations ---------- */
  function loadQuotes() {
    var list = document.getElementById("quotes-list");
    request("/api/account/quotes").then(function (data) {
      list.replaceChildren();
      if (!data.emailVerified) {
        list.appendChild(el("p", "text-sm text-on-surface-variant", "Confirm your email address to see quotations sent to you."));
        return;
      }
      if (!data.quotes.length) {
        list.appendChild(el("p", "text-sm text-on-surface-variant", "No quotations yet."));
        return;
      }
      data.quotes.forEach(function (quote) { list.appendChild(quoteCard(quote)); });
    }).catch(function () {});
  }

  function quoteCard(quote) {
    var card = el("article", "rounded-lg border border-primary/10 p-4 space-y-3 text-sm");
    var heading = el("div", "flex flex-wrap justify-between gap-2");
    heading.append(el("h3", "font-semibold text-primary", "Quotation " + quote.quoteNumber), el("span", "text-xs uppercase tracking-wide text-secondary", quote.status));
    card.appendChild(heading);
    if (quote.validUntil) card.appendChild(el("p", "text-xs text-on-surface-variant", "Valid until " + new Date(quote.validUntil).toLocaleDateString("en-IN")));
    var items = el("ul", "space-y-1");
    quote.items.forEach(function (item) {
      items.appendChild(el("li", "", item.quantity + " × " + item.description + " at " + money(item.unitPrice) + " = " + money(item.lineTotal)));
    });
    card.appendChild(items);
    if (quote.shipping) card.appendChild(el("p", "", "Shipping: " + money(quote.shipping)));
    card.appendChild(el("p", "font-semibold text-primary", "Total: " + money(quote.total)));
    if (quote.notes) card.appendChild(el("p", "whitespace-pre-line text-on-surface-variant", quote.notes));
    if (quote.terms) card.appendChild(el("p", "whitespace-pre-line text-xs text-on-surface-variant", quote.terms));
    if (quote.status !== "sent") return card;

    var form = el("form", "space-y-3 border-t border-primary/10 pt-3");
    var addressSelect = el("select", "w-full rounded border border-outline/50 bg-white p-3");
    addressSelect.setAttribute("aria-label", "Delivery address");
    if (!savedAddresses.length) addressSelect.appendChild(new Option("Add a saved address first (below)", ""));
    savedAddresses.forEach(function (a) {
      addressSelect.appendChild(new Option((a.label ? a.label + ": " : "") + a.line1 + ", " + a.city + " " + a.postalCode, String(a.id), a.isDefault, a.isDefault));
    });
    form.appendChild(el("label", "block font-medium", "Deliver to"));
    form.appendChild(addressSelect);
    var methods = el("div", "flex flex-wrap gap-4");
    quote.paymentMethods.forEach(function (method, index) {
      var label = el("label", "flex items-center gap-2");
      var radio = el("input");
      radio.type = "radio";
      radio.name = "paymentMethod";
      radio.value = method;
      radio.checked = index === 0;
      label.append(radio, document.createTextNode(method === "razorpay" ? "Pay online" : "Bank transfer"));
      methods.appendChild(label);
    });
    form.appendChild(methods);
    var message = el("p", "hidden text-sm");
    var buttons = el("div", "flex gap-3");
    var accept = el("button", "bg-primary text-white rounded px-5 py-2", "Accept and place order");
    var decline = el("button", "border border-primary/30 text-primary rounded px-5 py-2", "Decline");
    decline.type = "button";
    buttons.append(accept, decline);
    form.append(message, buttons);
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var address = savedAddresses.find(function (a) { return String(a.id) === addressSelect.value; });
      if (!address) {
        showMessage(message, "Please add and choose a delivery address.", true);
        return;
      }
      var method = form.querySelector("input[name='paymentMethod']:checked").value;
      var deliveryAddress = {
        name: address.name, email: currentUser.email, phone: address.phone,
        address: address.line1 + (address.line2 ? ", " + address.line2 : ""), city: address.city, state: address.state, postalCode: address.postalCode,
      };
      accept.disabled = true;
      send("POST", "/api/account/quotes/" + encodeURIComponent(quote.quoteNumber) + "/accept", { paymentMethod: method, deliveryAddress: deliveryAddress })
        .then(function (order) {
          var orderUrl = "order.html?number=" + encodeURIComponent(order.orderNumber) + "&token=" + encodeURIComponent(order.accessToken);
          if (order.orderId && window.Razorpay) {
            var payment = new window.Razorpay({
              key: order.keyId, amount: order.amount, currency: order.currency, name: "UP Mithas", order_id: order.orderId,
              description: "Order " + order.orderNumber, prefill: { name: address.name, email: currentUser.email, contact: address.phone },
              handler: function (response) {
                send("POST", "/api/orders/verify", { orderId: order.orderId, paymentId: response.razorpay_payment_id, signature: response.razorpay_signature })
                  .finally(function () { window.location.href = orderUrl; });
              },
              modal: { ondismiss: function () { window.location.href = orderUrl; } },
            });
            payment.open();
          } else {
            window.location.href = orderUrl;
          }
        })
        .catch(function (error) {
          accept.disabled = false;
          showMessage(message, error.message, true);
        });
    });
    decline.addEventListener("click", function () {
      if (!window.confirm("Decline this quotation?")) return;
      send("POST", "/api/account/quotes/" + encodeURIComponent(quote.quoteNumber) + "/reject").then(loadQuotes).catch(function (error) { showMessage(message, error.message, true); });
    });
    card.appendChild(form);
    return card;
  }

  /* ---------- Sign in / sign up / forgot password ---------- */
  function setMode(nextMode) {
    mode = nextMode;
    var signingUp = mode === "signup";
    var forgot = mode === "forgot";
    document.getElementById("auth-title").textContent = signingUp ? "Create your account" : forgot ? "Reset your password" : "Welcome back";
    document.getElementById("auth-description").textContent = signingUp
      ? "Create an account to manage your profile, addresses and orders."
      : forgot ? "Enter your email and we will send you a link to choose a new password." : "Sign in to manage your profile and orders.";
    document.getElementById("name-field").classList.toggle("hidden", !signingUp);
    authForm.elements.name.required = signingUp;
    document.getElementById("password-field").classList.toggle("hidden", forgot);
    authForm.elements.password.required = !forgot;
    authForm.elements.password.autocomplete = signingUp ? "new-password" : "current-password";
    document.getElementById("password-hint").classList.toggle("hidden", !signingUp);
    document.getElementById("forgot-toggle").classList.toggle("hidden", mode !== "login");
    document.getElementById("google-area").classList.toggle("hidden", forgot);
    document.getElementById("auth-submit").textContent = signingUp ? "Create account" : forgot ? "Send reset link" : "Sign in";
    document.getElementById("toggle-prompt").textContent = signingUp || forgot ? "Already have an account?" : "New to UP Mithas?";
    document.getElementById("auth-toggle").textContent = signingUp || forgot ? "Sign in" : "Create an account";
    authError.classList.add("hidden");
    authForm.reset();
  }

  document.getElementById("auth-toggle").addEventListener("click", function () { setMode(mode === "login" ? "signup" : "login"); });
  document.getElementById("forgot-toggle").addEventListener("click", function () { setMode("forgot"); });

  authForm.addEventListener("submit", function (event) {
    event.preventDefault();
    authError.classList.add("hidden");
    var submit = document.getElementById("auth-submit");
    var formData = new FormData(authForm);
    submit.disabled = true;
    var action;
    if (mode === "forgot") {
      action = send("POST", "/api/auth/forgot-password", { email: formData.get("email") }).then(function (data) {
        notice(data.message, false);
        setMode("login");
      });
    } else {
      var payload = { email: formData.get("email"), password: formData.get("password") };
      if (mode === "signup") payload.name = formData.get("name");
      action = send("POST", "/api/auth/" + mode, payload).then(function (data) {
        if (mode === "signup") notice("Account created. We have emailed you a link to confirm your address.", false);
        showAccount(data.user);
      });
    }
    action
      .catch(function (error) {
        authError.textContent = error.message;
        authError.classList.remove("hidden");
      })
      .finally(function () {
        submit.disabled = false;
      });
  });

  document.getElementById("reset-form").addEventListener("submit", function (event) {
    event.preventDefault();
    send("POST", "/api/auth/reset-password", { token: params.get("reset"), password: event.target.elements.password.value })
      .then(function (data) {
        window.history.replaceState(null, "", "account.html");
        notice("Your password has been changed and other devices have been signed out.", false);
        showAccount(data.user);
      })
      .catch(function (error) { showMessage(document.getElementById("reset-error"), error.message, true); });
  });

  /* ---------- Profile and security ---------- */
  profileForm.elements.customerType.addEventListener("change", function () {
    document.getElementById("business-fields").classList.toggle("hidden", profileForm.elements.customerType.value !== "business");
  });

  profileForm.addEventListener("submit", function (event) {
    event.preventDefault();
    var payload = {};
    ["name", "phone", "customerType", "companyName", "gstin"].forEach(function (field) { payload[field] = profileForm.elements[field].value; });
    var submit = profileForm.querySelector("button[type=submit]");
    submit.disabled = true;
    send("PUT", "/api/auth/profile", payload)
      .then(function (data) {
        currentUser = Object.assign(currentUser, data.user);
        showMessage(document.getElementById("profile-message"), "Profile saved.", false);
      })
      .catch(function (error) { showMessage(document.getElementById("profile-message"), error.message, true); })
      .finally(function () { submit.disabled = false; });
  });

  document.getElementById("password-form").addEventListener("submit", function (event) {
    event.preventDefault();
    var form = event.target;
    send("POST", "/api/auth/change-password", { currentPassword: form.elements.currentPassword.value, newPassword: form.elements.newPassword.value })
      .then(function () {
        form.reset();
        currentUser.hasPassword = true;
        document.getElementById("current-password-field").classList.remove("hidden");
        showMessage(document.getElementById("password-message"), "Password saved. Other devices have been signed out.", false);
      })
      .catch(function (error) { showMessage(document.getElementById("password-message"), error.message, true); });
  });

  document.getElementById("signout-all").addEventListener("click", function () {
    if (!window.confirm("Sign out on all devices, including this one?")) return;
    send("POST", "/api/auth/logout-all").then(function () { showLogin(); setMode("login"); }).catch(function (error) { window.alert(error.message); });
  });

  document.getElementById("signout-button").addEventListener("click", function () {
    send("POST", "/api/auth/logout").then(function () { showLogin(); setMode("login"); }).catch(function (error) { window.alert(error.message); });
  });

  document.getElementById("resend-verification").addEventListener("click", function () {
    send("POST", "/api/auth/resend-verification").then(function () { notice("We have sent you a new confirmation link.", false); })
      .catch(function (error) { notice(error.message, true); });
  });

  /* ---------- Google sign-in ---------- */
  function setupGoogleSignIn(clientId) {
    if (!clientId) {
      document.getElementById("google-unconfigured").classList.remove("hidden");
      return;
    }
    var script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = function () {
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: function (response) {
          send("POST", "/api/auth/google", { credential: response.credential })
            .then(function (data) {
              if (data.passwordRemoved) {
                notice("For your security, the password previously set on this account was removed. You can set a new one under Security.", false);
              }
              showAccount(data.user);
            })
            .catch(function (error) {
              authError.textContent = error.message;
              authError.classList.remove("hidden");
            });
        },
      });
      window.google.accounts.id.renderButton(document.getElementById("google-button"), {
        theme: "outline", size: "large", text: "continue_with", shape: "rectangular", width: 300,
      });
    };
    script.onerror = function () {
      showMessage(document.getElementById("google-unconfigured"), "Google sign-in could not be loaded.", true);
    };
    document.head.appendChild(script);
  }

  /* ---------- Start ---------- */
  request("/api/auth/config").then(function (config) { setupGoogleSignIn(config.googleClientId); })
    .catch(function () { document.getElementById("google-unconfigured").classList.remove("hidden"); });

  function loadUser() {
    return request("/api/auth/me").then(function (data) {
      if (data.user) showAccount(data.user);
      else showLogin();
    }).catch(function (error) {
      showLogin();
      authError.textContent = error.message;
      authError.classList.remove("hidden");
    });
  }

  if (params.get("reset")) {
    showOnly(resetView);
  } else if (params.get("verify")) {
    send("POST", "/api/auth/verify-email", { token: params.get("verify") })
      .then(function () { notice("Thank you. Your email address is confirmed.", false); })
      .catch(function (error) { notice(error.message, true); })
      .finally(function () {
        window.history.replaceState(null, "", "account.html");
        loadUser();
      });
  } else {
    loadUser();
  }
})();
