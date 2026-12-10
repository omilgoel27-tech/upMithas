(function () {
  "use strict";
  // Shows owner-provided policy text and business details from the server.
  // Nothing here is invented: missing policies say they are not published yet.
  var pages = {
    privacy: "Privacy policy",
    terms: "Terms & conditions",
    shipping: "Shipping policy",
    refunds: "Cancellations & refunds",
    contact: "Contact us",
  };
  var page = new URLSearchParams(window.location.search).get("page");
  if (!pages[page]) page = "contact";
  document.title = pages[page] + " - UP Mithas";
  document.getElementById("policy-title").textContent = pages[page];
  var body = document.getElementById("policy-body");

  function paragraph(text, className) {
    var p = document.createElement("p");
    if (className) p.className = className;
    p.textContent = text;
    body.appendChild(p);
  }

  fetch("/api/site-info")
    .then(function (response) { return response.json(); })
    .then(function (info) {
      var business = info.business || {};
      if (page !== "contact") {
        var text = (info.policies || {})[page] || "";
        if (text.trim()) {
          text.split(/\n\s*\n/).forEach(function (block) { paragraph(block.trim()); });
        } else {
          paragraph("This policy has not been published yet. Please contact us with any questions.", "text-on-surface-variant");
        }
      }
      var details = document.getElementById("business-details");
      var rows = [
        ["Business", business.legalName || business.tradeName],
        ["Address", business.registeredAddress],
        ["Email", business.supportEmail],
        ["Phone", business.supportPhone],
        ["Hours", business.supportHours],
        ["GSTIN", business.gstin],
        ["FSSAI licence", business.fssaiLicence],
      ].filter(function (row) { return row[1]; });
      if (!rows.length) {
        details.textContent = "Contact details will be published soon.";
        return;
      }
      rows.forEach(function (row) {
        var p = document.createElement("p");
        var label = document.createElement("span");
        label.className = "font-semibold";
        label.textContent = row[0] + ": ";
        p.appendChild(label);
        p.appendChild(document.createTextNode(row[1]));
        details.appendChild(p);
      });
    })
    .catch(function () {
      paragraph("This page could not be loaded. Please try again.", "text-error");
    });
})();
