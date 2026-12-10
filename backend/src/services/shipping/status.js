"use strict";

// Our shipment statuses, in delivery order. Courier statuses are mapped onto
// these; anything unknown keeps the shipment's current status.
const progress = ["created", "awb_assigned", "pickup_scheduled", "in_transit", "out_for_delivery", "delivered"];

// Maps a courier/aggregator status label to our status (keyword based, so it
// tolerates wording differences between couriers).
function mapCourierStatus(label) {
  const text = String(label || "").toUpperCase().replace(/[_-]+/g, " ");
  if (!text) return null;
  if (/\bRTO\b|RETURN(ED)? TO ORIGIN/.test(text)) return "rto";
  if (/CANCEL/.test(text)) return "cancelled";
  if (/UNDELIVERED|LOST|DAMAGED|DESTROYED/.test(text)) return "failed";
  if (/OUT FOR DELIVERY/.test(text)) return "out_for_delivery";
  if (/\bDELIVERED\b/.test(text)) return "delivered";
  if (/PICKED UP|IN TRANSIT|SHIPPED|REACHED|DISPATCHED|IN SCAN|ARRIVED/.test(text)) return "in_transit";
  if (/PICKUP (SCHEDULED|GENERATED|QUEUED)|OUT FOR PICKUP|MANIFEST/.test(text)) return "pickup_scheduled";
  if (/AWB ASSIGNED/.test(text)) return "awb_assigned";
  return null;
}

// True when moving from `current` to `next` is a forward step (or a terminal
// exception). Prevents late or out-of-order webhook events moving backwards.
function isAdvance(current, next) {
  if (!next || next === current) return false;
  if (["delivered", "cancelled", "rto", "failed"].includes(current)) return false;
  if (["cancelled", "rto", "failed"].includes(next)) return true;
  return progress.indexOf(next) > progress.indexOf(current);
}

module.exports = { mapCourierStatus, isAdvance, progress };
