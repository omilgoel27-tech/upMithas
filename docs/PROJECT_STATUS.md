# UP Mithas: project status

Last updated: 2026-12-10. Branch `feature/production-readiness` on the fork
(omilgoel27-tech/upMithas). Nothing is deployed, nothing has been bought, and no
live credentials have been used.

## Where things stand

| Area | Status |
|---|---|
| Code (phases 0 to 5) | Complete: accounts, catalogue, checkout, Razorpay, COD, wholesale quotations and bank transfers, central stock, admin, shipping abstraction, policy pages |
| Automated tests | 129 passing against real PostgreSQL 17 (`cd backend && npm test`) |
| Real-browser testing | **Not done** (jsdom only) |
| Razorpay | Code complete; never run with test keys |
| Shiprocket | Mock in use; adapter field names UNVERIFIED |
| Email | Outbox + SMTP code; no provider chosen |
| Hosting | Render evaluated and prepared (`render.yaml`); **not created** |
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
