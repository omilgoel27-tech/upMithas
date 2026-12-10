"use strict";
const { expireUnpaidOrders } = require("./services/orders");
const { processOutbox, enqueueEmail } = require("./services/email");
const { expireQuotes } = require("./services/quotations");
const { refreshTracking } = require("./services/shipments");
const templates = require("./services/email-templates");

// Emails the admin once when an item falls to its low-stock level.
async function lowStockAlerts(services) {
  return services.db.transaction(async function (tx) {
    await tx.query("UPDATE inventory SET low_stock_alerted_at = NULL WHERE low_stock_alerted_at IS NOT NULL AND on_hand - reserved > low_stock_threshold");
    const rows = await tx.many(
      `SELECT i.variant_id, v.sku, v.label, p.name AS product_name, i.on_hand - i.reserved AS available
       FROM inventory i JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id
       WHERE v.is_active AND i.low_stock_threshold > 0 AND i.on_hand - i.reserved <= i.low_stock_threshold
         AND i.low_stock_alerted_at IS NULL FOR UPDATE OF i`
    );
    if (!rows.length) return { alerted: 0 };
    const adminEmail = (await services.settings.get("notifications", tx)).adminEmail;
    if (adminEmail) {
      const business = await services.settings.get("business", tx);
      await enqueueEmail(tx, Object.assign(templates.lowStock(business, rows), { to: adminEmail }));
    }
    await tx.query("UPDATE inventory SET low_stock_alerted_at = now() WHERE variant_id = ANY($1)", [rows.map(function (r) { return r.variant_id; })]);
    return { alerted: rows.length };
  });
}

// Periodic background work. Each job takes a database advisory lock, so only
// one app instance runs it at a time. Returns a stop() function.
function startJobs(services, overrides) {
  const logger = services.logger;
  const jobs = Object.assign({
    expireUnpaidOrders: { everyMs: 60 * 1000, run: function () { return expireUnpaidOrders(services); } },
    sendEmails: { everyMs: 15 * 1000, run: function () { return processOutbox(services); } },
    expireQuotes: { everyMs: 15 * 60 * 1000, run: function () { return expireQuotes(services); } },
    lowStockAlerts: { everyMs: 15 * 60 * 1000, run: function () { return lowStockAlerts(services); } },
    refreshTracking: { everyMs: 30 * 60 * 1000, run: function () { return refreshTracking(services); } },
    purgeSessions: { everyMs: 60 * 60 * 1000, run: function () { return services.auth.deleteExpiredSessions(); } },
  }, services.extraJobs || {}, overrides || {});

  const timers = [];
  const running = new Set();
  let stopped = false;

  Object.keys(jobs).forEach(function (name) {
    const job = jobs[name];
    async function tick() {
      if (stopped || running.has(name)) return;
      running.add(name);
      try {
        const outcome = await services.db.withAdvisoryLock("job:" + name, job.run);
        if (!outcome.skipped && outcome.result && Object.values(outcome.result).some(function (v) { return v > 0; })) {
          logger.info({ job: name, result: outcome.result }, "Background job finished");
        }
      } catch (error) {
        logger.error({ err: error, job: name }, "Background job failed");
      } finally {
        running.delete(name);
      }
    }
    const timer = setInterval(tick, job.everyMs);
    timer.unref();
    timers.push(timer);
    setTimeout(tick, 1000).unref();
  });

  return async function stop() {
    stopped = true;
    timers.forEach(clearInterval);
    // Let jobs that are mid-run finish (up to 10 seconds).
    const deadline = Date.now() + 10000;
    while (running.size && Date.now() < deadline) {
      await new Promise(function (resolve) { setTimeout(resolve, 100); });
    }
  };
}

module.exports = { startJobs, lowStockAlerts };
