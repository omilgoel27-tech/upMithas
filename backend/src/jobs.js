"use strict";
const { expireUnpaidOrders } = require("./services/orders");
const { processOutbox } = require("./services/email");

// Periodic background work. Each job takes a database advisory lock, so only
// one app instance runs it at a time. Returns a stop() function.
function startJobs(services, overrides) {
  const logger = services.logger;
  const jobs = Object.assign({
    expireUnpaidOrders: { everyMs: 60 * 1000, run: function () { return expireUnpaidOrders(services); } },
    sendEmails: { everyMs: 15 * 1000, run: function () { return processOutbox(services); } },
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

module.exports = { startJobs };
