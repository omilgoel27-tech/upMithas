# Production-readiness work log

Branch: `feature/production-readiness` (from `main` @ c706968)

## 2026-12-10 — Git setup and initial audit

**Git**
- `origin` = omilgoel27-tech/upMithas (fork), `upstream` = divishgoel/upMithas.
- `main`, `origin/main` and `upstream/main` are all at c706968, so there is no divergence.
- Safety: the `upstream` push URL is set to `DISABLED-do-not-push-upstream`, and the `gh` default repo is set to the fork.
  Both are local git config only.

**Verified working (local smoke test, throwaway DB)**
- All 5 pages and images are served. Signup, session, `/api/auth/me` and account orders work.
- The wholesale enquiry is stored and validated. Server-side cart pricing works.
- Checkout returns 503 when Razorpay keys are absent (expected). PIN lookup works.
- No automated tests exist.

**Audit findings:** see the conversation summary. Key bugs:
- `frontend/main.js:565`: the wholesale form shows success even when the server returns an error.
- The PIN lookup returns an "NA" city and duplicates with trailing spaces.
- There is no rate limiting on login.
- `npm audit` reports 2 high-severity issues (tar, via the sqlite3 build chain).

**Decisions:** none yet. The architecture questions are awaiting owner review.

**Files changed:** `docs/WORKLOG.md` (this file).
