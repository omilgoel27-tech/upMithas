# Deployment guide

Nothing here has been deployed. Every paid service needs the owner's approval
first (see the decision report in WORKLOG.md).

## What runs where

- One Node.js 22 process (the Docker image in `Dockerfile`, or `node server.js`).
  It serves the website and API on `PORT` and runs the background jobs: payment
  expiry, email sending, quotation expiry, low-stock alerts, tracking refresh and
  session clean-up. Jobs use database locks, so running two instances is safe.
- PostgreSQL 15+ with UTF8 encoding. Migrations run automatically at startup.
- HTTPS in front (a reverse proxy such as Caddy or nginx, or the host's load
  balancer). Set `TRUST_PROXY=1` when there is exactly one proxy in front.

## Required production settings

Startup refuses to run without these:

| Variable | Notes |
|---|---|
| `NODE_ENV=production` | Turns on Secure cookies, HSTS and the strict checks below |
| `PUBLIC_BASE_URL` | `https://...`, the public site address used in email links |
| `APP_SECRET` | 32+ random characters; signs order links |
| `DATABASE_URL`, `DATABASE_SSL=require` | Managed databases normally need TLS |
| `EMAIL_TRANSPORT=smtp`, `EMAIL_FROM`, `SMTP_*` | A sending service is needed (cost decision) |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Test keys until live payments are approved |
| `TRUST_PROXY` | `1` behind one proxy; wrong values break rate limiting |

Optional: `GOOGLE_CLIENT_ID`, `SHIPPING_PROVIDER=shiprocket` plus the
`SHIPROCKET_*` settings (only after approval and verification), and `LOG_LEVEL`.

## First start

1. Create the database (UTF8) and set the variables above.
2. Start the app. It applies migrations and logs `UP Mithas is available`.
3. Check `GET /healthz` (process alive) and `GET /readyz` (database reachable).
4. Sign up on the site with the owner's email, confirm it from the email, then on
   the server run `npm run create-admin -- owner@example.com admin`.
5. In `admin.html`, open Settings and fill in every business detail, fee,
   bank-transfer detail and policy. The dashboard lists anything missing.
6. Create the real categories, products, sizes and stock (the demo seed is for
   development only and refuses to run in production).

## Razorpay

1. In the Razorpay dashboard (test mode first), enable automatic capture.
2. Add a webhook to `https://<site>/api/webhooks/razorpay` with a secret (put it
   in `RAZORPAY_WEBHOOK_SECRET`) and the events `payment.captured`,
   `payment.failed`, `order.paid`, `refund.processed` and `refund.failed`.
3. Razorpay requires the policy pages and contact details to be live before it
   activates a live account.

## Shiprocket (after approval)

1. Create an API user in Shiprocket (Settings > API). The email must differ from
   the main account. Set `SHIPROCKET_EMAIL` and `SHIPROCKET_PASSWORD`.
2. Set `SHIPROCKET_PICKUP_LOCATION` to the pickup location name configured in
   Shiprocket, and the pickup PIN code and package size in admin Settings.
3. Before switching `SHIPPING_PROVIDER=shiprocket`, verify the request and
   response field names in `backend/src/services/shipping/shiprocket.js`
   against Shiprocket's current API reference. They are marked UNVERIFIED.
4. The tracking webhook goes to `https://<site>/api/webhooks/shipping` with a
   token in `SHIPROCKET_WEBHOOK_TOKEN` (header name to be confirmed).

## Backups

- Use the managed database's daily automatic backups with at least 7 days of
  retention, plus point-in-time recovery if offered.
- Also take a weekly logical backup stored outside the database provider:
  `pg_dump --format=custom --no-owner "$DATABASE_URL" > upmithas-$(date +%F).dump`
- Test a restore before launch and every quarter, into a scratch database:
  `pg_restore --no-owner --dbname "$SCRATCH_DATABASE_URL" upmithas-YYYY-MM-DD.dump`
- Backups contain customer personal data: store them encrypted and restrict
  access.

## Monitoring

- Uptime check on `/readyz` every minute.
- Logs are JSON lines on stdout (pino); errors have `"level":50`. Keep at least
  30 days.
- The admin dashboard shows orders needing attention, transfers to verify, low
  stock and failed emails.

## Upgrades

Deploy a new image, which applies new migrations at start. Never edit a
migration that has been deployed; add a new file. Keep the previous image so
you can roll back, but note that migrations are not rolled back automatically.
