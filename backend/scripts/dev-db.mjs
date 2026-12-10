// Runs a local PostgreSQL for development (no system install needed) using
// the embedded-postgres package. Data is kept in backend/.dev-postgres.
// Usage: npm run db:dev   (then set DATABASE_URL as printed)
import EmbeddedPostgres from "embedded-postgres";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const backendDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const databaseDir = path.join(backendDir, ".dev-postgres");
const port = Number(process.env.DEV_DB_PORT) || 54320;
const pg = new EmbeddedPostgres({
  databaseDir, port, user: "upmithas", password: "upmithas-dev", persistent: true, onLog: () => {}, initdbFlags: ["--encoding=UTF8", "--locale=C"],
});
if (!fs.existsSync(path.join(databaseDir, "PG_VERSION"))) {
  console.log("Creating a local PostgreSQL data directory in", databaseDir);
  await pg.initialise();
}
await pg.start();
try {
  await pg.createDatabase("upmithas");
} catch (_error) {
  // Already exists.
}
console.log("PostgreSQL is running. Use:\n  DATABASE_URL=postgres://upmithas:upmithas-dev@localhost:" + port + "/upmithas\nPress Ctrl+C to stop.");
async function stop() {
  await pg.stop();
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
setInterval(() => {}, 1 << 30);
