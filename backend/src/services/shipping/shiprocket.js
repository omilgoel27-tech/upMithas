"use strict";
const crypto = require("node:crypto");
const { mapCourierStatus } = require("./status");

// Shiprocket adapter.
//
// VERIFICATION STATUS (2026-12-10): endpoints, request fields and response
// fields below were compared with Shiprocket's official API reference
// (apidocs.shiprocket.in, rendered in a browser): login, serviceability
// (pickup_postcode, delivery_postcode, weight in kg, cod; couriers with
// freight_charge, cod, estimated_delivery_days), adhoc order fields, AWB
// assignment (response.data.awb_code), pickup, label (label_url), tracking
// (tracking_data.shipment_track / shipment_track_activities / track_url),
// cancel ({ ids }) and tracking webhooks (x-api-key, awb, current_status,
// scans). NOT shown in the reference: the login response field ("token" is
// assumed). Nothing has been run against a real Shiprocket account yet.
function createShiprocketProvider(options) {
  const baseUrl = options.baseUrl;
  const fetchImpl = options.fetch || fetch;
  let token = null;
  let tokenExpiresAt = 0;

  async function login() {
    const response = await fetchImpl(baseUrl + "/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: options.email, password: options.password }),
      signal: AbortSignal.timeout(15000),
    });
    const body = await response.json().catch(function () { return {}; });
    if (!response.ok || typeof body.token !== "string") throw new Error("Shiprocket login failed (HTTP " + response.status + ").");
    token = body.token;
    // Tokens last 10 days; refresh after 9 to be safe.
    tokenExpiresAt = Date.now() + 9 * 24 * 60 * 60 * 1000;
  }

  async function call(method, path, payload, retried) {
    if (!token || Date.now() > tokenExpiresAt) await login();
    const response = await fetchImpl(baseUrl + path, {
      method: method,
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 401 && !retried) {
      token = null;
      return call(method, path, payload, true);
    }
    const body = await response.json().catch(function () { return {}; });
    if (!response.ok) {
      const error = new Error("Shiprocket " + method + " " + path.split("?")[0] + " failed (HTTP " + response.status + "): " + (body.message || "no message"));
      error.httpStatus = response.status;
      error.body = body;
      throw error;
    }
    return body;
  }

  function kilograms(grams) {
    return Math.max(0.1, Math.round(grams / 10) / 100);
  }

  function splitName(fullName) {
    const parts = String(fullName).trim().split(/\s+/);
    return { first: parts[0], last: parts.slice(1).join(" ") };
  }

  return {
    name: "shiprocket",
    isMock: false,

    async checkServiceability(request) {
      const query = new URLSearchParams({
        pickup_postcode: options.pickupPostalCode(),
        delivery_postcode: request.deliveryPostalCode,
        weight: String(kilograms(request.weightGrams || 1000)),
        cod: request.cod ? "1" : "0",
      });
      let body;
      try {
        body = await call("GET", "/courier/serviceability/?" + query.toString());
      } catch (error) {
        // Shiprocket answers "not serviceable" with a 404-style error.
        if (error.httpStatus === 404 || error.httpStatus === 422) return { serviceable: false, codAvailable: false, estimatedDays: null, courierName: "" };
        throw error;
      }
      const couriers = (body.data && body.data.available_courier_companies) || [];
      if (!couriers.length) return { serviceable: false, codAvailable: false, estimatedDays: null, courierName: "" };
      const price = function (c) { return Number(c.freight_charge !== undefined ? c.freight_charge : c.rate); };
      const best = couriers.slice().sort(function (a, b) { return price(a) - price(b); })[0];
      return {
        serviceable: true,
        codAvailable: couriers.some(function (c) { return Number(c.cod) === 1; }),
        estimatedDays: Number(best.estimated_delivery_days) || null,
        courierName: best.courier_name || "",
      };
    },

    async createShipment(request) {
      const ship = request.shippingAddress;
      const bill = request.billingAddress;
      const billName = splitName(bill.name);
      const shipName = splitName(ship.name);
      const created = await call("POST", "/orders/create/adhoc", {
        order_id: request.orderNumber,
        // "YYYY-MM-DD HH:mm" in Indian time.
        order_date: new Date(new Date(request.orderDate).getTime() + 330 * 60 * 1000).toISOString().slice(0, 16).replace("T", " "),
        pickup_location: options.pickupLocation,
        billing_customer_name: billName.first,
        billing_last_name: billName.last,
        billing_address: bill.address,
        billing_city: bill.city,
        billing_pincode: bill.postalCode,
        billing_state: bill.state,
        billing_country: "India",
        billing_email: bill.email,
        billing_phone: bill.phone.replace(/\D/g, "").slice(-10),
        shipping_is_billing: false,
        shipping_customer_name: shipName.first,
        shipping_last_name: shipName.last,
        shipping_address: ship.address,
        shipping_city: ship.city,
        shipping_pincode: ship.postalCode,
        shipping_state: ship.state,
        shipping_country: "India",
        shipping_email: ship.email,
        shipping_phone: ship.phone.replace(/\D/g, "").slice(-10),
        order_items: request.items.map(function (item) {
          return { name: item.name, sku: item.sku, units: item.quantity, selling_price: item.unitPricePaise / 100, hsn: item.hsnCode || "" };
        }),
        payment_method: request.cod ? "COD" : "Prepaid",
        sub_total: request.collectPaise / 100,
        length: request.package.lengthCm,
        breadth: request.package.breadthCm,
        height: request.package.heightCm,
        weight: kilograms(request.weightGrams),
      });
      if (!created.shipment_id) throw new Error("Shiprocket did not return a shipment ID.");
      const assigned = await call("POST", "/courier/assign/awb", { shipment_id: created.shipment_id });
      const awbData = assigned.response && assigned.response.data;
      if (!awbData || !awbData.awb_code) throw new Error("Shiprocket did not assign an AWB: " + (assigned.message || "no courier available"));
      await call("POST", "/courier/generate/pickup", { shipment_id: [created.shipment_id] });
      let labelUrl = "";
      try {
        const label = await call("POST", "/courier/generate/label", { shipment_id: [created.shipment_id] });
        labelUrl = label.label_url || "";
      } catch (_error) {
        // A missing label can be generated later from the Shiprocket panel.
      }
      return {
        providerOrderId: String(created.order_id || ""),
        providerShipmentId: String(created.shipment_id),
        awb: String(awbData.awb_code),
        courierName: awbData.courier_name || "",
        trackingUrl: "",
        labelUrl: labelUrl,
        status: "pickup_scheduled",
      };
    },

    async cancelShipment(shipment) {
      if (shipment.provider_order_id) await call("POST", "/orders/cancel", { ids: [Number(shipment.provider_order_id) || shipment.provider_order_id] });
    },

    async getTracking(shipment) {
      const body = await call("GET", "/courier/track/awb/" + encodeURIComponent(shipment.awb));
      const data = body.tracking_data || {};
      const activities = Array.isArray(data.shipment_track_activities) ? data.shipment_track_activities : [];
      const current = Array.isArray(data.shipment_track) && data.shipment_track[0] ? data.shipment_track[0].current_status : "";
      return {
        status: mapCourierStatus(current),
        trackingUrl: data.track_url || "",
        events: activities.map(function (a) {
          return {
            status: a["sr-status-label"] || a.status || "",
            description: a.activity || "",
            location: a.location || "",
            occurredAt: a.date,
          };
        }),
      };
    },

    // Shiprocket sends tracking updates with the token you set in the panel
    // in the x-api-key header (UNVERIFIED header name; check when enabling).
    parseWebhook(request) {
      const received = request.get("x-api-key") || "";
      const expected = options.webhookToken || "";
      if (!expected || received.length !== expected.length ||
          !crypto.timingSafeEqual(Buffer.from(received), Buffer.from(expected))) {
        const error = new Error("Invalid webhook token");
        error.status = 401;
        throw error;
      }
      const body = request.body || {};
      if (!body.awb) return null;
      return {
        awb: String(body.awb),
        status: mapCourierStatus(body.current_status || body.shipment_status),
        events: (Array.isArray(body.scans) ? body.scans : []).map(function (s) {
          return { status: s["sr-status-label"] || s.status || "", description: s.activity || "", location: s.location || "", occurredAt: s.date };
        }),
      };
    },
  };
}

module.exports = { createShiprocketProvider };
