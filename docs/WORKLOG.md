# Production-readiness work log

Branch: `feature/production-readiness` (from `main` @ c706968).
Baseline tag: `baseline-pre-phase0` (c706968).

## Decisions (owner, 2026-12-10)

1. Keep Express with static HTML/CSS/JS. No framework migration or rewrite.
2. Shipping: prepare for Shiprocket behind a provider abstraction. Use mock/test mode until live credentials are approved.
3. Wholesale payment: Razorpay and bank transfer. Bank transfers are marked paid only after admin verification.
4. Existing data: don't migrate, delete or overwrite any SQLite database until we know whether it holds real records.
5. Keep GSTIN, HSN codes, GST rates, FSSAI licence, catalogue, wholesale prices and contact details configurable. Never invent them.
6. Never push to upstream, deploy, or use live credentials without approval.

## 2026-12-10 — Git setup and audit

- `origin` = omilgoel27-tech/upMithas (fork), `upstream` = divishgoel/upMithas. There was no divergence.
- The `upstream` push URL is disabled locally, and the `gh` default repo is set to the fork.
- Existing SQLite data: none on this machine. There is no `backend/data/`, no `.env`, and a database was never committed.
  A deployed copy elsewhere (if any) is unknown and must be checked with the original owner before migration.

## 2026-12-10 — Phase 0 (complete, awaiting review)

| Commit | Change |
|---|---|
| 37b88b4 | Black-box regression tests (26) written and passing against the **unchanged** baseline |
| 61b8746 | Backend split into `backend/src/` modules; the same 26 tests pass unchanged |
| 0cc12d5 | PIN lookup: drop "NA" placeholders and whitespace duplicates (stubbed tests) |
| b406689 | Security headers (helmet), rate limits, JSON API errors, SQLite foreign keys, hourly session purge, `npm audit fix` |
| e8652f7 | Frontend: wholesale form shows server errors; the cart drawer no longer uses innerHTML (jsdom tests) |

The suite has **46 passing tests** (`cd backend && npm test`). Nothing calls an external service.
A startup migration on an old-schema database (no `user_id` column) was verified to keep existing rows.

**Rate limits** (per process, in memory):

| What | Limit |
|---|---|
| Sign-in, per IP | 20 per 15 minutes |
| Failed sign-ins, per email | 5 per 15 minutes |
| Sign-up | 10 per hour |
| Wholesale enquiry | 10 per hour |
| PIN lookup | 60 per 10 minutes |
| Checkout | 30 per 15 minutes |

**Accepted for now / deferred:**
- **CSP is report-only.** Tailwind still loads from its CDN with inline config. Enforce the CSP after browser testing with Razorpay and Google sign-in (Phase 5).
- **One remaining `tar` advisory.** It is install-time only, via sqlite3, and goes away when PostgreSQL replaces SQLite (Phase 1).
- **Products are still defined in both `catalog.js` and the HTML, and `loadProducts()` is a stub.** Planned for Phase 1 (database catalogue).
- **The checkout panel markup is duplicated across 4 pages.** Planned for Phase 2 or 5.
- **Homepage/heritage images hot-link `lh3.googleusercontent.com/aida-public/...`.** These are design-mockup URLs that may expire. Replace them with owned images before launch.
- **The wholesale contact phone `+918001234567` looks like a placeholder.** It will become configurable.
- **Rate limits are kept in memory**, which is fine for one server process. A shared store is needed if the app ever runs on several servers.

**Files added/changed:**
- `backend/server.js`
- `backend/src/**` (new)
- `backend/test/**` (new)
- `backend/package.json`, `package-lock.json`: added helmet and express-rate-limit, plus jsdom as a dev dependency
- `backend/.env.example`: NODE_ENV, TRUST_PROXY
- `frontend/main.js`
- `README.md`
- `docs/WORKLOG.md`

## 2026-12-10 — Phase 0 review correction: SQLite foreign keys

- **Review concern:** a possible unreachable second `return` in `backend/src/db.js`.
  The committed file had a single `return db.exec("PRAGMA foreign_keys = ON;" + schema)`, so there was no unreachable code.
  The concatenation had never been verified, though.
- **Verified:** new tests run against the previous version also pass. node-sqlite3 `exec` runs every statement, so enforcement was already on.
- **Change:** enabling foreign keys is now its own first initialization step (`PRAGMA foreign_keys = ON`).
  It is read back with `PRAGMA foreign_keys`, and startup fails if it is not 1. The schema runs as a separate statement.
  This is a per-connection setting; node-sqlite3 uses one connection per Database object.
- **New `backend/test/db.test.js` (7 tests, on the app's own connection):**
  - the setting is on
  - an orphan session or order insert is rejected with `SQLITE_CONSTRAINT` / "FOREIGN KEY constraint failed"
  - guest orders (NULL user) are still allowed
  - deleting a user cascades to their sessions
  - re-initializing is safe
  - control: a fresh connection without the setting accepts the orphan row
- **Result:** `npm test`: **53 tests, 53 pass, 0 fail.**
- **Files:** `backend/src/db.js`, `backend/test/db.test.js`, `backend/package.json` (test script), `docs/WORKLOG.md`.

## Next: Phase 1 (PostgreSQL). Not started; waiting for owner review of Phase 0.
