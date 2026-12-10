// Test runner: starts one embedded PostgreSQL for the whole run (unless
// TEST_DATABASE_URL points at an existing server), then runs node --test.
// Each test file creates and drops its own database.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const backendDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const files = args.length ? args : fs.readdirSync(path.join(backendDir, "test")).filter((f) => f.endsWith(".test.js")).sort().map((f) => "test/" + f);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

let pg;
let dataDir;
let adminUrl = process.env.TEST_DATABASE_URL;
if (!adminUrl) {
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const port = await freePort();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "upmithas-pg-"));
  pg = new EmbeddedPostgres({ databaseDir: dataDir, port, user: "postgres", password: "postgres", persistent: false, onLog: () => {}, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
  await pg.initialise();
  await pg.start();
  adminUrl = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
}

const child = spawn(process.execPath, ["--test", "--test-concurrency=1", "--test-reporter=" + (process.env.TEST_REPORTER || "spec"), ...files], {
  cwd: backendDir,
  stdio: "inherit",
  env: { ...process.env, TEST_DATABASE_URL: adminUrl, NODE_ENV: "test" },
});
const code = await new Promise((resolve) => child.on("exit", (c) => resolve(c ?? 1)));
if (pg) {
  await pg.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
process.exit(code);
