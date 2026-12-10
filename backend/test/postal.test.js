"use strict";
// PIN code lookup against a local stub of the India Post API (no internet).
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { startServer, client } = require("./helpers");
const { locationsFromPostOffices } = require("../src/routes/postal");

// Shape of real api.postalpincode.in data for 226001, including its "NA" and
// trailing-space entries.
const fixtures = {
  "226001": [{ Status: "Success", PostOffice: [
    { Name: "Lucknow GPO", Block: "Lucknow", District: "Lucknow", State: "Uttar Pradesh" },
    { Name: "Hazratganj", Block: "NA", District: "Lucknow", State: "Uttar Pradesh" },
    { Name: "Secretariat", Block: "Lucknow ", District: "Lucknow", State: "Uttar Pradesh" },
  ] }],
  "110001": [{ Status: "Success", PostOffice: [
    { Name: "Connaught Place", Block: "New Delhi", District: "Central Delhi", State: "Delhi" },
    { Name: "Parliament House", Block: "NA", District: "New Delhi", State: "Delhi" },
  ] }],
  "744101": [{ Status: "Success", PostOffice: [
    { Name: "Port Blair", Block: "Port Blair", District: "South Andaman", State: "Andaman & Nicobar Islands" },
  ] }],
  "999999": [{ Status: "Error", PostOffice: null }],
};

let stub;
let server;
before(async function () {
  stub = http.createServer(function (request, response) {
    const pin = request.url.split("/").pop();
    if (pin === "500500") {
      response.writeHead(500);
      return response.end();
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(fixtures[pin] || [{ Status: "Error", PostOffice: null }]));
  });
  await new Promise(function (resolve) { stub.listen(0, "127.0.0.1", resolve); });
  server = await startServer({ POSTAL_LOOKUP_URL: "http://127.0.0.1:" + stub.address().port + "/pincode/" });
});
after(async function () {
  if (server) await server.stop();
  if (stub) stub.close();
});

describe("PIN code lookup", function () {
  it("drops NA placeholders and merges whitespace duplicates", async function () {
    const response = await client(server.baseUrl).get("/api/postal-codes/226001");
    assert.equal(response.status, 200);
    assert.deepEqual(response.json, { locations: [{ city: "Lucknow", state: "Uttar Pradesh" }] });
  });

  it("falls back to the district when the block is NA", async function () {
    const response = await client(server.baseUrl).get("/api/postal-codes/110001");
    assert.deepEqual(response.json.locations, [
      { city: "New Delhi", state: "Delhi" },
    ]);
  });

  it("normalizes old state names", async function () {
    const response = await client(server.baseUrl).get("/api/postal-codes/744101");
    assert.deepEqual(response.json.locations, [{ city: "Port Blair", state: "Andaman and Nicobar Islands" }]);
  });

  it("returns 404 for unknown PIN codes and 502 when the service fails", async function () {
    assert.equal((await client(server.baseUrl).get("/api/postal-codes/999999")).status, 404);
    const failed = await client(server.baseUrl).get("/api/postal-codes/500500");
    assert.equal(failed.status, 502);
    assert.equal(failed.json.error, "PIN code lookup is temporarily unavailable.");
  });

  it("ignores malformed records", function () {
    assert.deepEqual(locationsFromPostOffices([null, {}, { Block: "NA", District: "na", Name: " ", State: "Delhi" }, { Block: "X", State: "NA" }]), []);
  });
});
