# UP Mithas: project status

Last updated: 2026-12-10 (QA pass). Branch `feature/production-readiness` on the fork
(omilgoel27-tech/upMithas). Nothing is deployed, nothing has been bought, and no
live credentials have been used.

## Where things stand

| Area | Status |
|---|---|
| Code (phases 0 to 5) | Complete: accounts, catalogue, checkout, Razorpay, COD, wholesale quotations and bank transfers, central stock, admin, shipping abstraction, policy pages |
| Automated tests | 131 passing against real PostgreSQL 17 (`cd backend && npm test`) |
| Real-browser testing | 39 Playwright tests passing in Chromium, desktop and Pixel 7 (`npm run test:e2e`) |
| Razorpay | Matches the official docs; browser flow tested with a MOCK gateway; never run with Razorpay test keys |
| Shiprocket | Adapter matches the official API reference (read in a browser); never run against a Shiprocket account |
| Email | SMTP delivery and retries tested against a local SMTP receiver; no provider chosen |
| Hosting | `render.yaml` checked against Render's official schema; **not applied** |
| Business details and policies | **Missing**: see `LAUNCH_CHECKLIST.md` section A |

## Render assessment (2026-12-10, from render.com docs and pricing)

**Compatible: yes.** One Node web service serves the static frontend and the API,
plus one Render PostgreSQL in the same region.

| Requirement | How the app meets it |
|---|---|
| Bind to `PORT` (Render default 10000) on all interfaces | `server.js` listens on `PORT`; rehearsed on 10000 |
| Node version | `.nvmrc` = 22 (Render reads it); `engines` >=22 <25 |
| Health check | `healthCheckPath: /healthz`; the server only listens after the database is reachable and migrated |
| Migrations | `preDeployCommand: node backend/scripts/migrate.js` (paid plans); `server.js` also migrates; advisory lock prevents double runs; tested twice on an empty DB |
| Zero-downtime deploy and SIGTERM | Render sends SIGTERM 60 s after switching traffic and kills after 30 s; our shutdown finished in 57 ms with exit 0 (rehearsed) |
| Secrets | Environment variables only; `render.yaml` uses `sync: false` and a generated `APP_SECRET`; startup refuses unsafe production configuration |
| Database access | Internal URL only, `ipAllowList: []` (no internet access to the DB) |
| Build | `npm ci --prefix backend --omit=dev`: 131 packages, 25 MB, no test tools |

**Region:** Render has no India region. Singapore is the closest, and the web
service and database must share a region. Expect roughly 50–100 ms extra latency
from India (an estimate, not measured). The region cannot be changed later.

**Recommended plan (Hobby workspace, $0):**

| Item | USD/month | Notes |
|---|---|---|
| Web service 0.5c-512mb | 7.00 | Free tier unsuitable: sleeps after 15 min, docs say not for production |
| Postgres 0.1c-256mb | 6.00 | Free Postgres is deleted after 30 days and has no backups |
| Postgres storage 1 GB | 0.30 | $0.30/GB; grows automatically when 90% full |
| Bandwidth | 0 to ~2 | 5 GB included, then $0.15/GB |
| **Total** | **≈ 13.30 to 15.30** | ≈ ₹1,240–1,420 at ₹93/USD, before GST |

With 18% GST (or reverse charge if GST-registered) and card forex charges:
**about ₹1,500–1,750/month**. Recommended upgrade when orders grow: Postgres
0.5c-1g ($19) gives ≈ ₹2,900–3,200/month. The Pro workspace (+$25) gives a 7-day
point-in-time recovery window instead of 3 days, 25 GB bandwidth and teammates.

## Open risks

1. Hobby backups: point-in-time recovery covers only 3 days; dashboard logical exports are kept 7 days. A weekly downloaded export, stored encrypted off Render, is needed.
2. Large product images (1–1.6 MB PNGs, about 2.7 MB per first visit) use bandwidth quickly. Compress or replace them with owner photos.
3. `TRUST_PROXY=1` must be checked after the first deploy: the admin dashboard shows the IP the server sees.
4. Internal Postgres TLS (`DATABASE_SSL=require`, no certificate verification) has not been tested against Render. If the connection fails, unset `DATABASE_SSL` (traffic stays on Render's private network).
5. Rolling back code does not roll back the database. Migrations must stay backward-compatible (add, don't rename or drop in the same release).
6. Production refuses to start without SMTP, so an email provider is a hard blocker.
7. Render dashboard access equals database access: use a strong password and two-factor login on the Render account.

## Verification levels (2026-12-10)

| Feature | Mocked | Tested locally | Checked against official docs | Tested with the real service |
|---|---|---|---|---|
| Accounts, verification, reset, roles | n/a | Yes (API + browser) | n/a | n/a |
| Catalogue, cart, checkout, COD, stock | n/a | Yes (API + browser) | n/a | n/a |
| Wholesale quotes, bank transfer | n/a | Yes (API + browser) | n/a | n/a |
| Razorpay checkout and signatures | Gateway mocked | Yes | **Yes**: checkout signature, webhook signature, event-ID duplicates, payloads, refunds, 40-character receipt limit | No (needs test keys and a public URL) |
| Razorpay webhooks | Signed locally | Yes | Yes | No: Razorpay only delivers to public URLs, so this needs staging |
| Shiprocket | Mock provider in use | Adapter tested against a stub | **Yes**: field names, plus the webhook `x-api-key` header and must-return-200 rule. The login response field is not shown in the reference. | No (needs an API user) |
| Email (SMTP) | Log transport in development | Yes (local SMTP receiver) | n/a | No (needs a provider) |
| Google sign-in | Verifier faked | Yes | No | No (needs a client ID) |
| Render Blueprint | n/a | n/a | **Yes** (official schema: plans, region, fields) | Not applied |
| Docker image | n/a | Not built (no Docker here) | n/a | n/a |

## Ready for a controlled staging deployment?

**Technically yes.** The code, tests, browser journeys and the Render configuration are ready.
Staging is also the only way to test Razorpay webhooks, because Razorpay delivers only to public URLs.

Staging still needs the owner's approval for:
- the paid Render resources (≈ ₹1,500–1,750/month)
- an SMTP provider (production refuses to start without one)
- Razorpay **test** keys

It is **not ready for public launch** until:
- business details and policies are entered
- real products, photos and stock are added
- Razorpay and Shiprocket test-mode runs on staging succeed
- the health claims on the pack images are reviewed

## Issues to review with the owner (found in QA)

- **Product images show health and quality claims.** Examples: "High in iron", "Immunity booster", "100% natural & organic", "No chemicals & added sugar". Food-labelling and advertising rules (FSSAI) restrict such claims, and "organic" normally needs certification. Confirm or replace the images.
- **Brand spelling:** the pack images say "UP MITHAAS"; the website says "UP Mithas".
- **Large images:** product photos are 1–1.6 MB PNGs.
