"use strict";

// Emails are written to the email_outbox table (in the same transaction as the
// change that caused them, where possible) and sent by a background job, so a
// mail server outage never breaks checkout or sign-up.

function maskEmail(email) {
  const at = email.indexOf("@");
  return at > 1 ? email[0] + "***" + email.slice(at) : "***";
}

async function enqueueEmail(executor, message) {
  await executor.query(
    "INSERT INTO email_outbox (to_email, subject, text_body, template) VALUES ($1, $2, $3, $4)",
    [message.to, message.subject.slice(0, 200), message.text, message.template]
  );
}

// "log" transport: records the email as sent without delivering it.
function createLogTransport(logger) {
  return {
    name: "log",
    async send(message) {
      logger.info({ to: maskEmail(message.to), subject: message.subject, template: message.template }, "Email not sent (EMAIL_TRANSPORT=log)");
    },
  };
}

function createSmtpTransport(config) {
  const nodemailer = require("nodemailer");
  const transporter = nodemailer.createTransport({
    host: config.email.smtp.host,
    port: config.email.smtp.port,
    secure: config.email.smtp.secure,
    auth: config.email.smtp.user ? { user: config.email.smtp.user, pass: config.email.smtp.password } : undefined,
  });
  return {
    name: "smtp",
    async send(message) {
      await transporter.sendMail({ from: config.email.from, to: message.to, subject: message.subject, text: message.text });
    },
  };
}

function createMailer(config, logger) {
  return config.email.transport === "smtp" ? createSmtpTransport(config) : createLogTransport(logger);
}

// Sends due emails. Failures are retried with back-off, up to 8 attempts.
async function processOutbox(deps, limit) {
  const rows = await deps.db.transaction(async function (tx) {
    return tx.many(
      `SELECT * FROM email_outbox WHERE status = 'pending' AND send_after <= now()
       ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [limit || 20]
    ).then(async function (due) {
      // Push them back briefly so a second worker does not pick them up.
      if (due.length) {
        await tx.query("UPDATE email_outbox SET send_after = now() + interval '5 minutes' WHERE id = ANY($1)", [due.map(function (r) { return r.id; })]);
      }
      return due;
    });
  });
  let sent = 0;
  for (const row of rows) {
    try {
      await deps.mailer.send({ to: row.to_email, subject: row.subject, text: row.text_body, template: row.template });
      await deps.db.query("UPDATE email_outbox SET status = 'sent', sent_at = now(), attempts = attempts + 1, last_error = '' WHERE id = $1", [row.id]);
      sent += 1;
    } catch (error) {
      const attempts = row.attempts + 1;
      await deps.db.query(
        `UPDATE email_outbox SET attempts = $2, last_error = $3,
                status = CASE WHEN $2 >= 8 THEN 'failed' ELSE 'pending' END,
                send_after = now() + make_interval(mins => power(2, $2)::int)
         WHERE id = $1`,
        [row.id, attempts, String(error && error.message).slice(0, 500)]
      );
      deps.logger.warn({ emailId: row.id, attempts: attempts, err: error }, "Email delivery failed");
    }
  }
  return { sent: sent, attempted: rows.length };
}

module.exports = { enqueueEmail, createMailer, processOutbox, maskEmail };
