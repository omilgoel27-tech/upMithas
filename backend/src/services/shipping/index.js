"use strict";
const { createMockProvider } = require("./mock");
const { createShiprocketProvider } = require("./shiprocket");

// Chooses the shipping provider from configuration. Every provider offers:
// checkServiceability, createShipment, cancelShipment, getTracking, parseWebhook.
function createShippingProvider(config, settings) {
  if (config.shipping.provider === "shiprocket") {
    const s = config.shipping.shiprocket;
    let pickupPostalCode = "";
    const provider = createShiprocketProvider({
      baseUrl: s.baseUrl, email: s.email, password: s.password, webhookToken: s.webhookToken, pickupLocation: s.pickupLocation,
      pickupPostalCode: function () { return pickupPostalCode; },
    });
    // The pickup PIN lives in business settings; refresh it before use.
    const check = provider.checkServiceability;
    provider.checkServiceability = async function (request) {
      pickupPostalCode = (await settings.get("shipping")).pickupPostalCode;
      if (!pickupPostalCode) throw new Error("Set the pickup PIN code in business settings before using Shiprocket.");
      return check(request);
    };
    return provider;
  }
  return createMockProvider(config.shipping.mock);
}

module.exports = { createShippingProvider };
