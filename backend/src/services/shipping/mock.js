"use strict";
const crypto = require("node:crypto");

// MOCK shipping provider for development and tests. It never contacts a
// courier. All valid PIN codes are serviceable with COD, except those listed
// in SHIPPING_MOCK_UNSERVICEABLE / SHIPPING_MOCK_NO_COD (comma-separated).
// Shipments get fake AWB numbers starting with "MOCK".
function createMockProvider(options) {
  options = options || {};
  const unserviceable = new Set(options.unserviceable || []);
  const noCod = new Set(options.noCod || []);
  const calls = [];

  return {
    name: "mock",
    isMock: true,
    calls: calls,
    async checkServiceability(request) {
      calls.push(["serviceability", request.deliveryPostalCode]);
      const serviceable = !unserviceable.has(request.deliveryPostalCode);
      return {
        serviceable: serviceable,
        codAvailable: serviceable && !noCod.has(request.deliveryPostalCode),
        estimatedDays: serviceable ? 5 : null,
        courierName: serviceable ? "Mock Courier" : "",
      };
    },
    async createShipment(request) {
      calls.push(["create", request.orderNumber]);
      if (options.failCreate) throw new Error("Simulated courier failure");
      const id = crypto.randomBytes(4).toString("hex");
      return {
        providerOrderId: "MOCKORD-" + id,
        providerShipmentId: "MOCKSHP-" + id,
        awb: "MOCK" + Date.now().toString().slice(-8) + id.slice(0, 2).toUpperCase(),
        courierName: "Mock Courier",
        trackingUrl: "",
        labelUrl: "",
        status: "awb_assigned",
      };
    },
    async cancelShipment(shipment) {
      calls.push(["cancel", shipment.awb]);
    },
    async getTracking(shipment) {
      calls.push(["track", shipment.awb]);
      return { status: null, events: [] };
    },
    // Mock webhooks are not accepted; use the admin "simulate" action instead.
    parseWebhook() {
      return null;
    },
  };
}

module.exports = { createMockProvider };
