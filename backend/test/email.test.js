"use strict";
// SMTP delivery through the outbox, against a tiny local SMTP receiver
// written here (no email leaves the machine; no extra packages).
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { loadConfig } = require("../src/config");
const { createMailer, enqueueEmail, processOutbox } = require("../src/services/email");
const { createTestDatabase } = require("./support/database");
const { silentLogger } = require("./helpers");

// Minimal SMTP server: records messages, or rejects recipients when `reject` is set.
function startSmtpSink() {
  const sink = { messages: [], reject: false };
  const server = net.createServer(function (socket) {
    let data = null;
    let message = { from: "", to: [], body: "" };
    let buffer = "";
    socket.write("220 sink ESMTP\r\n");
    socket.on("data", function (chunk) {
      buffer += chunk.toString("utf8");
      let index;
      while ((index = buffer.indexOf("\r\n")) !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (data !== null) {
          if (line === ".") {
            message.body = data.join("\n");
            sink.messages.push(message);
            message = { from: "", to: [], body: "" };
            data = null;
            socket.write("250 queued\r\n");
          } else {
            data.push(line.startsWith("..") ? line.slice(1) : line);
          }
          continue;
        }
        const command = line.slice(0, 4).toUpperCase();
        if (command === "EHLO" || command === "HELO") socket.write("250 sink\r\n");
        else if (command === "MAIL") { message.from = line; socket.write("250 ok\r\n"); }
        else if (command === "RCPT") {
          if (sink.reject) socket.write("550 mailbox unavailable\r\n");
          else { message.to.push(line); socket.write("250 ok\r\n"); }
        }
        else if (command === "DATA") { data = []; socket.write("354 go ahead\r\n"); }
        else if (command === "QUIT") { socket.write("221 bye\r\n"); socket.end(); }
        else if (command === "RSET" || command === "NOOP") socket.write("250 ok\r\n");
        else socket.write("502 not implemented\r\n");
      }
    });
    socket.on("error", function () {});
  });
  return new Promise(function (resolve) {
    server.listen(0, "127.0.0.1", function () {
      sink.port = server.address().port;
      sink.close = function () { return new Promise(function (r) { server.close(r); }); };
      resolve(sink);
    });
  });
}

let sink;
let testDb;
let deps;
before(async function () {
  sink = await startSmtpSink();
  testDb = await createTestDatabase();
  const config = loadConfig({
    DATABASE_URL: testDb.url, EMAIL_TRANSPORT: "smtp", EMAIL_FROM: "UP Mithas <shop@example.test>",
    SMTP_HOST: "127.0.0.1", SMTP_PORT: String(sink.port), SMTP_SECURE: "false",
  });
  deps = { db: testDb.db, logger: silentLogger, mailer: createMailer(config, silentLogger) };
});
after(async function () {
  if (testDb) await testDb.drop();
  if (sink) await sink.close();
});

describe("SMTP email delivery", function () {
  it("sends queued emails with the configured sender and marks them sent", async function () {
    await enqueueEmail(testDb.db, { to: "customer@example.com", subject: "Order UPM000001 confirmed", text: "Thank you for your order ₹160.", template: "order_confirmed" });
    const result = await processOutbox(deps);
    assert.deepEqual(result, { sent: 1, attempted: 1 });
    assert.equal(sink.messages.length, 1);
    const message = sink.messages[0];
    assert.match(message.from, /shop@example\.test/);
    assert.match(message.to[0], /customer@example\.com/);
    assert.match(message.body, /Subject: Order UPM000001 confirmed/);
    const row = await testDb.db.one("SELECT status, attempts FROM email_outbox WHERE to_email = 'customer@example.com'");
    assert.deepEqual(row, { status: "sent", attempts: 1 });
    assert.deepEqual(await processOutbox(deps), { sent: 0, attempted: 0 }, "not sent twice");
  });

  it("retries with back-off when the mail server refuses, then gives up after 8 attempts", async function () {
    sink.reject = true;
    await enqueueEmail(testDb.db, { to: "bounce@example.com", subject: "Hello", text: "x", template: "verify_email" });
    await processOutbox(deps);
    let row = await testDb.db.one("SELECT status, attempts, last_error, send_after > now() AS delayed FROM email_outbox WHERE to_email = 'bounce@example.com'");
    assert.equal(row.status, "pending");
    assert.equal(row.attempts, 1);
    assert.match(row.last_error, /550/);
    assert.equal(row.delayed, true, "retried later, not immediately");

    for (let i = 0; i < 7; i += 1) {
      await testDb.db.query("UPDATE email_outbox SET send_after = now() WHERE to_email = 'bounce@example.com'");
      await processOutbox(deps);
    }
    row = await testDb.db.one("SELECT status, attempts FROM email_outbox WHERE to_email = 'bounce@example.com'");
    assert.deepEqual(row, { status: "failed", attempts: 8 });
    sink.reject = false;
  });
});
