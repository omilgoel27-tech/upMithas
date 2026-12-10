"use strict";
// Shared helpers for the black-box API tests. Each test file starts the real
// server.js in a child process with its own temporary SQLite database, so the
// same tests cover the app before and after internal refactoring.
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const sqlite3 = require("sqlite3");

const backendDir = path.join(__dirname, "..");

function freePort() {
  return new Promise(function (resolve, reject) {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", function () {
      const port = server.address().port;
      server.close(function () { resolve(port); });
    });
  });
}

// Starts the server. `env` overrides are applied on top of a clean baseline so a
// developer's backend/.env (dotenv never overrides set variables) cannot leak in.
async function startServer(env) {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upmithas-test-"));
  const databasePath = path.join(dir, "test.db");
  const childEnv = Object.assign({}, process.env, {
    PORT: String(port),
    DATABASE_PATH: databasePath,
    NODE_ENV: "test",
    RAZORPAY_KEY_ID: "",
    RAZORPAY_KEY_SECRET: "",
    GOOGLE_CLIENT_ID: "",
    // Generous limits for functional tests; rate limiting has its own tests.
    RATE_LIMIT_MULTIPLIER: "100",
  }, env || {});

  const child = spawn(process.execPath, ["server.js"], {
    cwd: backendDir,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  await new Promise(function (resolve, reject) {
    const timer = setTimeout(function () {
      reject(new Error("Server did not start in time. Output:\n" + output));
    }, 15000);
    function onData(chunk) {
      output += chunk;
      if (output.includes("available at")) {
        clearTimeout(timer);
        resolve();
      }
    }
    child.stdout.on("data", onData);
    child.stderr.on("data", function (chunk) { output += chunk; });
    child.on("exit", function (code) {
      clearTimeout(timer);
      reject(new Error("Server exited with code " + code + ". Output:\n" + output));
    });
  });
  child.removeAllListeners("exit");

  return {
    baseUrl: "http://127.0.0.1:" + port,
    databasePath: databasePath,
    output: function () { return output; },
    async stop() {
      if (child.exitCode === null) {
        await new Promise(function (resolve) {
          child.once("exit", resolve);
          child.kill();
        });
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// Small fetch wrapper that keeps a cookie jar per "client".
function client(baseUrl) {
  let cookie = "";
  return {
    get cookie() { return cookie; },
    set cookie(value) { cookie = value; },
    async request(method, urlPath, body, extraHeaders) {
      const headers = Object.assign({}, extraHeaders || {});
      if (cookie) headers.cookie = cookie;
      let payload;
      if (body !== undefined) {
        headers["content-type"] = headers["content-type"] || "application/json";
        payload = typeof body === "string" ? body : JSON.stringify(body);
      }
      const response = await fetch(baseUrl + urlPath, { method: method, headers: headers, body: payload, redirect: "manual" });
      const setCookie = response.headers.get("set-cookie");
      if (setCookie) {
        const pair = setCookie.split(";")[0];
        cookie = pair.endsWith("=") ? "" : pair;
      }
      const text = await response.text();
      let json;
      try { json = JSON.parse(text); } catch (_error) { json = undefined; }
      return { status: response.status, headers: response.headers, setCookie: setCookie, text: text, json: json };
    },
    get(urlPath, headers) { return this.request("GET", urlPath, undefined, headers); },
    post(urlPath, body, headers) { return this.request("POST", urlPath, body === undefined ? {} : body, headers); },
    put(urlPath, body, headers) { return this.request("PUT", urlPath, body, headers); },
  };
}

function withDatabase(databasePath, fn) {
  return new Promise(function (resolve, reject) {
    const db = new sqlite3.Database(databasePath);
    Promise.resolve(fn(db)).then(
      function (value) { db.close(function () { resolve(value); }); },
      function (error) { db.close(function () { reject(error); }); }
    );
  });
}

function dbRun(databasePath, sql, params) {
  return withDatabase(databasePath, function (db) {
    return new Promise(function (resolve, reject) {
      db.run(sql, params || [], function (error) {
        if (error) reject(error);
        else resolve({ lastID: this.lastID, changes: this.changes });
      });
    });
  });
}

function dbGet(databasePath, sql, params) {
  return withDatabase(databasePath, function (db) {
    return new Promise(function (resolve, reject) {
      db.get(sql, params || [], function (error, row) {
        if (error) reject(error);
        else resolve(row);
      });
    });
  });
}

function razorpaySignature(secret, orderId, paymentId) {
  return crypto.createHmac("sha256", secret).update(orderId + "|" + paymentId).digest("hex");
}

const validAddress = Object.freeze({
  name: "Test Customer",
  email: "customer@example.com",
  phone: "9876543210",
  address: "12 Test Street",
  city: "Lucknow",
  state: "Uttar Pradesh",
  postalCode: "226001",
});

let emailCounter = 0;
function uniqueEmail(prefix) {
  emailCounter += 1;
  return (prefix || "user") + "." + process.pid + "." + Date.now() + "." + emailCounter + "@example.com";
}

module.exports = {
  startServer,
  client,
  dbRun,
  dbGet,
  razorpaySignature,
  validAddress,
  uniqueEmail,
};
