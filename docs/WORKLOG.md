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


## 2026-12-10: Autonomous mandate, Phases 0 to 5 (code complete, awaiting owner inputs)

**Owner decisions recorded:**
- Keep Express with static HTML/JS.
- Use PostgreSQL.
- Payments: Razorpay (test mode only), COD, and bank transfer for wholesale with admin verification.
- Shipping: Shiprocket behind an abstraction, mock until approved.
- Node 22/24.
- The demo has no real data.

**Routine technical decisions made:**
- **SQLite removed**, not migrated: no real data existed.
- **Embedded PostgreSQL 17** (`embedded-postgres`, dev dependency) for tests and local development, so nothing is installed system-wide. Databases are forced to UTF8; Windows defaulted to WIN1252.
- **Full-roadmap schema** in `0001_initial.sql`, with money in paise and CHECK constraints. `0002` adds low-stock alert tracking.
- **Online orders reserve stock**, committed on payment. Unpaid orders expire after the payment window, after first asking Razorpay for missed captures. COD commits stock immediately.
- **Late payments**: confirmed if stock remains, otherwise flagged for refund. Duplicate payments are flagged.
- **Guest order links** use an HMAC of the order number keyed by `APP_SECRET`.
- **Emails use an outbox table** sent by a job with retries. The `log` transport is used in development.
- **Google linking**: an unverified password account loses its password and sessions when the real email owner signs in with Google. A password reset verifies the email and ends all sessions.
- **Roles**: staff run operations. Only admins handle money (refunds, transfer verification), prices, stock, settings and roles. All admin changes are written to `audit_log`.
- **Retail prices are treated as GST-inclusive** (`checkout.pricesIncludeGst`, to be confirmed by the owner). GST is shown only when a product has a rate configured.
- **Customers can cancel only unpaid orders.** Anything else goes through an admin: not inventing a cancellation policy.

**Commits:**
- `a960046`: Google pre-hijack fix; Node >=22 <25.
- `dfdc58c`: PostgreSQL, orders, inventory, payments, account security.
- `f5293eb`: admin API, wholesale quotations, bank transfers, refunds, low-stock alerts.
- `7fd8832`: shipping abstraction, mock courier, Shiprocket adapter, tracking.
- `3976200`: frontend (catalogue, checkout, order, account, admin and policy pages).
- Next commit: deployment files and docs.

**Tests:**
- `npm test`: **128 tests pass** against real PostgreSQL 17.12. The core suite also passed on Node 22.24 and 24.24 before the PostgreSQL change.
- An end-to-end HTTP smoke test against `server.js` with the dev database passed:
  - signup, then email verification, then `create-admin`
  - admin settings and stock
  - guest COD order, then mock shipment, then delivered/paid
  - enquiry, then quotation, then acceptance by bank transfer, then UTR reported, then admin verification, then confirmed
  - emails queued for each step

**Mocked vs real:**

| Area | Status |
|---|---|
| Razorpay | Fake client in tests; real SDK in code. Never run with real or test keys yet. |
| Razorpay webhooks | Signature and flow tested with locally signed payloads |
| Google sign-in | Fake verifier in tests; real Google library in code; never run live |
| Shipping | Mock provider by default |
| Shiprocket adapter | Tested only against a local stub; field names UNVERIFIED (the API reference could not be read) |
| Email | Outbox plus `log` transport; SMTP code path untested |
| Dockerfile | Not built (Docker is not installed on this machine) |
| Browser testing | jsdom only. **No real-browser test yet.** |

**Remaining work, in order:**
1. Owner inputs: business details, policies, catalogue, decisions (see `docs/LAUNCH_CHECKLIST.md`).
2. Razorpay test-mode run in a real browser, including the webhook (needs test keys and a public URL or tunnel).
3. Manual browser QA of every page, especially admin.html, checkout and mobile layouts.
4. Build Tailwind locally instead of the CDN, then enforce the CSP (currently report-only).
5. Replace the hot-linked `lh3.googleusercontent.com` mock-up images with owned images.
6. Shiprocket: verify the field names with test credentials and enable it after approval.
7. Hosting and email provider set-up after approval. Restore-test the backups.
8. Not built yet: GST tax invoices (PDF), SMS/WhatsApp notifications, admin two-factor login, product image upload (images are currently set by path or URL).

## 2026-12-10: Render deployment preparation (nothing created or deployed)

- **Research:** Render docs and pricing read on render.com (17 pages). Findings are in `docs/PROJECT_STATUS.md`.
  - Unverified: the Blueprint plan-name keys, the default install command, and rootDir behaviour. Avoided by building from the repo root.
- **Rehearsal** on a clean `git archive` with `NODE_ENV=production`:
  - production install OK: 131 packages, 25 MB, no dev tools
  - pre-deploy migrate on an empty database, twice: OK
  - demo seed refuses to run; a missing `APP_SECRET` is refused
  - server on port 10000: `/healthz`, `/readyz`, HSTS and caching headers OK
  - SIGTERM: clean shutdown in 57 ms, exit 0
- **Changes:**
  - `render.yaml`: blueprint, not applied
  - image cache headers (1 week; pages, scripts and API revalidate)
  - the admin dashboard shows the request IP so TRUST_PROXY can be checked
  - Render steps in `DEPLOYMENT.md`
  - new `docs/PROJECT_STATUS.md`
- **Architecture unchanged:** one web service serves frontend and API; one database.
- **Tests:** 129 pass (one new caching test).
- **Decision:** native Node runtime rather than Docker on Render. It is simpler, reads `.nvmrc` and needs no image build. The Dockerfile stays as a portable alternative and is still unbuilt.

## 2026-12-10: Pre-launch QA (no hosting, purchases or live credentials)

**Browser testing:**
- Playwright 1.65 with Chromium (dev dependency). The harness (`backend/e2e/global-setup.js`) runs embedded PostgreSQL and the real app in-process. Razorpay is MOCKED: a server fake plus a stand-in checkout script that signs like Razorpay.
- **39 browser tests pass** (`npm run test:e2e`):
  - sign-up, email verification, login, password reset
  - browsing, filters, search and the new product page
  - cart quantities and addresses
  - PIN code checks (unserviceable, no COD)
  - COD checkout with a saved address
  - online payment: pay, dismiss and retry, cancel unpaid
  - wholesale: enquiry, admin quotation, bank-transfer acceptance with UTR, admin verification, mock shipment through to delivery
  - a quotation paid online
  - role permissions for customer, staff and admin
  - stock adjustment, settings and policies shown on the site
  - layout and JavaScript errors on 8 pages, desktop and mobile
  - checkout and admin pages on mobile
- One early run had a single failure that did not reproduce on 3 later runs. It coincided with slow CDN loading (5.2 minutes against about 1 minute normally).

**Bugs fixed:**
- `frontend/admin.js`: a slow response from a previously opened admin tab could overwrite the current tab. Found from screenshots; each tab now renders into its own container. Covered by a browser test.
- 5 storefront pages (`index`, `shop`, `wholesale`, `heritage`, `product`): on mobile, checkout content showed below the sticky order buttons.
- `frontend/product.js`: the heading used undefined style classes.
- `backend/src/services/shipping/shiprocket.js`: courier price is `freight_charge` (per the official reference), not `rate`; the order date is now sent in Indian time.
- `backend/src/app.js`: the shipping webhook returns 200 even when processing fails (Shiprocket requires it; the polling job recovers).
- `render.yaml`: plan IDs changed to `0.5c-512mb` and `0.1c-256mb`; `autoDeployTrigger: "off"` replaces the deprecated `autoDeploy`.

**Added:**
- `frontend/product.html` and `product.js` (product details page)
- `backend/e2e/*`, `backend/playwright.config.js`
- `backend/test/email.test.js` (SMTP delivery and retries against a local receiver)

**Integration checks against official docs:**
- **Razorpay:** all points match our implementation.
- **Shiprocket:** the reference was read by rendering apidocs.shiprocket.in in Chromium. Field names match, except the courier price (fixed). The login response field is not documented. Webhook rules: the token arrives in `x-api-key`; the URL must not contain "shiprocket", "kartrocket", "sr" or "kr"; the endpoint must return 200.
- **Render:** the Blueprint was checked field by field against render.com/schema/render.yaml.json. A full validator run (`npx ajv-cli`) was blocked by the session's permission policy.

**Tests:** 131 automated and 39 browser, all passing.
