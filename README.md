# UP Mithas

Online shop for UP Mithas jaggery and sweets: retail, wholesale and business
customers across India.

- `frontend/`: static HTML, CSS and JavaScript pages.
- `backend/`: Node.js + Express API and PostgreSQL database.

Payments use Razorpay (test mode until approved), cash on delivery, and bank
transfer for approved wholesale orders. Shipping goes through a provider
interface. It currently uses a mock; Shiprocket is ready to plug in once approved.

## Requirements

- Node.js 22 or 24 (see `.nvmrc`).
- PostgreSQL 15 or newer with UTF8 encoding. For local development,
  `npm run db:dev` runs a private PostgreSQL inside the project (nothing to install).

## Run locally

From `backend/`:

1. `npm install`
2. `npm run db:dev`. Leave it running; it prints the `DATABASE_URL`.
3. Copy `.env.example` to `.env` and adjust it if needed. The defaults work with
   `db:dev`. Emails are only logged, and shipping is mocked.
4. `npm run seed:demo` loads the three demo products with demo stock
   (development only).
5. `npm start`, then open `http://localhost:3000`.

To enable checkout payments locally, set Razorpay **test** keys in `.env`.
Without keys, online payment reports "not configured". COD is off until it is
switched on in the business settings.

### Useful commands

| Command | What it does |
|---|---|
| `npm test` | Runs all tests against a temporary PostgreSQL |
| `npm run migrate` | Applies pending database migrations (also done at startup) |
| `npm run create-admin -- you@example.com admin` | Gives an existing, verified account the `admin` or `staff` role |

## Tests

`npm test` starts a temporary PostgreSQL and gives each test file its own
database. It never contacts Razorpay, Google, Shiprocket, India Post or a mail
server: those are replaced by local fakes. To use an existing server instead,
set `TEST_DATABASE_URL`. `TEST_LOG=1` prints server errors while debugging.

## Code layout

| Path | Contents |
|---|---|
| `backend/server.js` | Starts the app: config check, migrations, HTTP server, background jobs, graceful shutdown |
| `backend/migrations/` | SQL migrations, applied in order. Never edit one that has been deployed. |
| `backend/src/services/` | Business logic: catalogue, inventory, orders, settings, email, notifications |
| `backend/src/routes/` | HTTP API routes |
| `backend/src/jobs.js` | Background jobs: payment expiry, email sending, session cleanup |
| `docs/WORKLOG.md` | Decisions, progress and the list of business details still needed |
