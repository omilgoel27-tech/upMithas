(function () {
  "use strict";
  // Order confirmation and tracking page: order.html?number=UPM000123&token=...
  // Signed-in owners can open it without the token.
  var params = new URLSearchParams(window.location.search);
  var number = params.get("number") || "";
  var token = params.get("token") || "";
  var query = token ? "?token=" + encodeURIComponent(token) : "";

  var statusText = {
    pending_payment: "Awaiting payment",
    confirmed: "Confirmed",
    processing: "Being packed",
    shipped: "On its way",
    delivered: "Delivered",
    cancelled: "Cancelled",
    returned: "Returned",
  };
  var shipmentText = {
    awb_assigned: "Shipment booked",
    pickup_scheduled: "Waiting for courier pickup",
    in_transit: "In transit",
    out_for_delivery: "Out for delivery",
    delivered: "Delivered",
    rto: "Being returned to us",
  };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function money(paise) {
    return "₹" + (paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  }
  function toast(message) {
    if (window.UPMithasToast) window.UPMithasToast(message);
  }
  function request(url, options) {
    return fetch(url, options || {}).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
        return data;
      });
    });
  }
  function post(url, body) {
    return request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({ token: token }, body || {})) });
  }

  function render(order) {
    document.getElementById("order-loading").classList.add("hidden");
    document.getElementById("order-view").classList.remove("hidden");
    document.getElementById("order-number").textContent = "Order " + order.orderNumber;
    document.getElementById("order-status").textContent = statusText[order.status] || order.status;

    var note = "";
    if (order.status === "pending_payment" && order.paymentMethod === "bank_transfer") {
      note = "Please transfer " + money(order.total) + " using the bank details we emailed you, quoting " + order.orderNumber + ".";
    } else if (order.status === "pending_payment") {
      note = "Your order is reserved until " + new Date(order.paymentDueBy).toLocaleString("en-IN") + ". Complete the payment to confirm it.";
    } else if (order.paymentMethod === "cod" && order.paymentStatus === "cod_pending") {
      note = "Please pay " + money(order.total) + " in cash when your order arrives.";
    } else if (order.paymentStatus === "refund_pending") {
      note = "Your payment will be refunded.";
    } else if (order.paymentStatus === "refunded" || order.paymentStatus === "partially_refunded") {
      note = "A refund has been issued.";
    }
    if (order.status === "cancelled" && order.cancelReason) note = (note ? note + " " : "") + "Reason: " + order.cancelReason + ".";
    document.getElementById("order-note").textContent = note;

    var actions = document.getElementById("order-actions");
    actions.replaceChildren();
    if (order.status === "pending_payment" && order.razorpay && window.UPMithasPay && typeof window.Razorpay === "function") {
      var pay = el("button", "bg-primary text-white px-5 py-3 rounded", "Pay " + money(order.total) + " now");
      pay.type = "button";
      pay.addEventListener("click", function () {
        window.UPMithasPay(
          { keyId: order.razorpay.keyId, orderId: order.razorpay.orderId, amount: order.total, currency: "INR", orderNumber: order.orderNumber },
          { name: order.shippingAddress.name, email: order.shippingAddress.email, phone: order.shippingAddress.phone },
          function () { toast("Payment successful."); load(); },
          function () { load(); }
        );
      });
      actions.appendChild(pay);
    }
    if (order.status === "pending_payment") {
      var cancel = el("button", "border border-primary/30 text-primary px-5 py-3 rounded", "Cancel order");
      cancel.type = "button";
      cancel.addEventListener("click", function () {
        if (!window.confirm("Cancel this order?")) return;
        post("/api/orders/" + encodeURIComponent(order.orderNumber) + "/cancel").then(function () { toast("Order cancelled."); load(); })
          .catch(function (error) { toast(error.message); });
      });
      actions.appendChild(cancel);
    }
    document.getElementById("bank-transfer-form").classList.toggle("hidden", !(order.status === "pending_payment" && order.paymentMethod === "bank_transfer"));

    var items = document.getElementById("order-items");
    items.replaceChildren();
    order.items.forEach(function (item) {
      var li = el("li", "py-2 flex justify-between gap-4 text-sm");
      li.append(el("span", "", item.qty + " × " + item.name + (item.size ? " (" + item.size + ")" : "")), el("span", "", money(item.lineTotal)));
      items.appendChild(li);
    });
    var totals = document.getElementById("order-totals");
    totals.replaceChildren();
    [["Items", order.subtotal], ["Delivery", order.shipping], ["Cash on delivery fee", order.codFee], ["Total", order.total]].forEach(function (row) {
      if (row[0] !== "Total" && row[0] !== "Items" && !row[1]) return;
      var line = el("div", "flex justify-between" + (row[0] === "Total" ? " font-semibold text-primary" : ""));
      line.append(el("dt", "", row[0]), el("dd", "", money(row[1])));
      totals.appendChild(line);
    });

    var a = order.shippingAddress || {};
    document.getElementById("order-address").textContent = [a.name, a.address, a.city + ", " + a.state + " " + a.postalCode, a.phone].filter(Boolean).join("\n");
    var tracking = document.getElementById("order-tracking");
    tracking.replaceChildren();
    order.shipments.forEach(function (s) {
      var p = el("p", "", (shipmentText[s.status] || s.status) + (s.courier ? " with " + s.courier : "") + (s.awb ? " (tracking number " + s.awb + ")" : ""));
      tracking.appendChild(p);
      if (s.trackingUrl && /^https:\/\//.test(s.trackingUrl)) {
        var link = el("a", "text-secondary underline", "Track your parcel");
        link.href = s.trackingUrl;
        link.target = "_blank";
        link.rel = "noopener";
        tracking.appendChild(link);
      }
    });
  }

  function load() {
    request("/api/orders/" + encodeURIComponent(number) + query)
      .then(function (data) { render(data.order); })
      .catch(function (error) {
        document.getElementById("order-loading").classList.add("hidden");
        var message = document.getElementById("order-error");
        message.textContent = error.message === "Order not found." ? "We could not find this order. Please use the link from your email, or sign in." : error.message;
        message.classList.remove("hidden");
      });
  }

  document.getElementById("bank-transfer-form").addEventListener("submit", function (event) {
    event.preventDefault();
    var reference = event.target.elements.reference.value;
    post("/api/orders/" + encodeURIComponent(number) + "/bank-transfer", { reference: reference })
      .then(function (data) { toast(data.message); event.target.reset(); })
      .catch(function (error) { toast(error.message); });
  });

  if (!number) {
    document.getElementById("order-loading").textContent = "No order selected.";
  } else {
    load();
  }
})();
