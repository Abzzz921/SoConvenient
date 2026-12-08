# SoConvenient — progress log

Concise checkpoints so work can resume without repeating completed tasks. Setup and activation steps are in `README.md`.

## State (8 Dec 2026)
- Stack: React Router 7 (SSR) + Cloudflare Workers, D1, R2, one-minute cron, Stripe Connect (separate charges and transfers), custom auth (PBKDF2 + hashed session tokens), Resend for email (fail-closed when unset).
- Migrations `0001_schema` → `0004_alerts_and_archive`. A fresh database holds only the taxonomy (154 categories) and 13 retailer names, all inactive. No operational rows.
- All four areas built and wired to the backend: customer site, provider portal, shopper/driver portal, admin dashboard. Every mutation goes through `POST /api/<action>`.
- Design (8 Dec 2026 redesign): service-first, black/white/charcoal, no brand hue. System font (San Francisco on Apple, Inter elsewhere), black header bar on every area, pill buttons, hairline panels. Home: black hero with search, five photographed categories, photo tiles, assurances, shopping as a secondary section. Category pages carry a photo banner; `/services` is a photo grid; search also returns matching categories (stem match, so "plumber" finds Plumbing). 23 Unsplash-licensed photographs in `public/img/`, credited in `ASSETS.md`.
- Spec gaps closed since the previous checkpoint: listing/product/avatar photo removal, document withdrawal, driver profile editing + coverage areas, payout hold/release, category delete, finance exceptions (failed transfers, mismatches, unrefunded cancellations), refunds on cancelled records, search price/date filters, transaction alert emails, staff alerts, support case assignment, private-file view audit, expired-document enforcement, optional completion auto-confirm (off until set), stale-request expiry, listing archive/restore.

## Verified
- `npm run check`: typecheck, ESLint, 152 tests (8 files), production build, `wrangler deploy --dry-run` (default and `CLOUDFLARE_ENV=staging`).
- Client bundle scanned: no secrets, SQL or server code in `build/client`.
- Browser, isolated test environment (:5071, synthetic accounts): every journey in `md/ACCEPTANCE.md` §3 for all four roles, plus staff least-privilege, suspension, launch gates, CSV import/export, payout hold, case assignment.
- Responsive: no horizontal overflow at 390 and 768 on customer, provider, driver and admin pages; desktop at 1280–1440.
- Normal local database inspected: zero users, bookings, orders, listings, products, reviews, ledger rows.

## Not verifiable locally (needs the founder's accounts)
- Real Cloudflare deploy (D1/R2 creation, secrets, domain).
- Real Stripe test-mode run: Connect onboarding, hosted checkout, webhook delivery, refund, transfer. Locally these run against the Stripe test double in `tests/stripe-double.ts` only.
- Real email delivery through Resend.
- Founder decisions: policies, launch confirmations, fees, delivery area and windows, verified catalogue prices, first providers and drivers.

## Deliberate choices
- Document expiry blocks providers only in regulated categories; shoppers/drivers are blocked fully.
- Peak/overnight rates are not implemented (optional in the spec). No notification opt-out. A failed alert email is not retried.
- A reviewed application's unreviewed documents can't be withdrawn by the applicant; rejected ones can, accepted ones never.
- Shopper/driver compensation is recorded, never paid automatically.

## Notes
- `.npmrc` has `legacy-peer-deps=true` (npm arborist crash otherwise).
- `compatibility_date` is pinned to what the installed `workerd` supports (2026-08-01).
- Invariant: a partial refund also lowers the agreed total, so `due = total − (paid − refunded)`.
- A failed Stripe refund is never retried under the same key; staff re-issue after checking Finance → Exceptions.
- `.stack`, `.row` and `.grid` each set their own `--gap`; a nested one no longer inherits its parent's.
- Use Write/Edit or a script file for code containing backslashes or apostrophes; shell heredocs/`node -e` mangle them.
- API validation errors return 422.
- `.e2e/` holds only synthetic test records (git-ignored). Wipe with `npm run e2e -- --reset` or delete the folder.
