"use strict";
// Real-browser tests (Chromium). Run: npm run test:e2e
// The app and an embedded PostgreSQL start in e2e/global-setup.js. Razorpay is
// MOCKED (server fake + a stand-in checkout script); nothing external is paid
// or contacted except the CDN assets the pages already load (Tailwind, fonts).
const { defineConfig, devices } = require("@playwright/test");

module.exports = defineConfig({
  testDir: "./e2e",
  workers: 1,
  timeout: 60000,
  expect: { timeout: 10000 },
  reporter: [["list"]],
  globalSetup: require.resolve("./e2e/global-setup.js"),
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] }, testMatch: /responsive\.spec\.js/ },
  ],
});
