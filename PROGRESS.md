# SoConvenient — progress log

Concise checkpoints so work can resume without repeating completed tasks. Setup and activation steps are in `README.md`.

## State (12 Dec 2026)
- Stack: React Router 7 (SSR) + Cloudflare Workers, D1, R2, one-minute cron, Stripe Connect (separate charges and transfers), custom auth (PBKDF2 + hashed session tokens), Resend for email (fail-closed when unset).
- Migrations `0001_schema` → `0005_managed_marketplace`. A fresh database holds only the taxonomy (154 categories) and 13 retailer names, all inactive. No operational rows.
- All four areas built and wired to the backend: customer site, provider portal, shopper/driver portal, admin dashboard. Every mutation goes through `POST /api/<action>`.
- Design (8 Dec 2026 redesign): service-first, black/white/charcoal, no brand hue. System font (San Francisco on Apple, Inter elsewhere), black header bar on every area, pill buttons, hairline panels. Home: black hero with search, five photographed categories, photo tiles, assurances, shopping as a secondary section. Category pages carry a photo banner; `/services` is a photo grid; search also returns matching categories (stem match, so "plumber" finds Plumbing). 23 Unsplash-licensed photographs in `public/img/`, credited in `ASSETS.md`.
- Spec gaps closed since the previous checkpoint: listing/product/avatar photo removal, document withdrawal, driver profile editing + coverage areas, payout hold/release, category delete, finance exceptions (failed transfers, mismatches, unrefunded cancellations), refunds on cancelled records, search price/date filters, transaction alert emails, staff alerts, support case assignment, private-file view audit, expired-document enforcement, optional completion auto-confirm (off until set), stale-request expiry, listing archive/restore.

- Stage 1, managed marketplace (12 Dec 2026): customers pick a service, not a provider. One form at `/book` covers instant, scheduled, emergency and quotation requests; public provider and listing pages are gone. Providers confirm availability on every job (auto-accept retired) and give an arrival time for as-soon-as-possible work. Quotation requests go to up to five providers at once; customers compare them as "Provider A/B". Staff can allocate any open request.
- Stage 2, admin and provider management (12 Dec 2026): customers no longer set a price; providers do, and a budget is optional. Admin overview has a manual-intervention queue and request/quote/booking counts; bookings filter by open, confirmed-and-live and refunded. `/admin/providers` finds eligible providers by service, postcode and time (a booked or blocked provider drops out). On a booking staff can offer to several providers at once (first to confirm wins), switch an unassigned request to quotes, record a quote a provider gave by phone (published anonymously; the provider is told and can amend or withdraw it), and replace the provider up to payout. A paid replacement at or below the paid price confirms automatically and refunds any difference. Staff can create and invite providers (the invite email needs Resend) and file documents for them. The provider dashboard lists unread updates. No new migration.
- Stage 3, refinement (13 Dec 2026): a paid booking's replacement provider now needs the customer's approval (`booking.replacement`: approve confirms and refunds any saving; decline returns it to our team); staff can no longer approve on their behalf, and a paid customer can't rematch. Provider phone/email need the new `providers.contact` capability (admin, operations), so support staff see neither in bookings, the finder or user records. Visitors set a postcode once (header chip, home search; first-party `sc_area` cookie) and it drives service availability, the booking address and the shop's delivery check. Shop page has a photo header and groups stores by type; products without a licensed photo show no stand-in image.
- Stage 4, deployment (13 Dec 2026): Stages 1–3 pushed to main and deployed by Workers Builds (CI green). The build's deploy command is not `npm run deploy` (migrations didn't run), so 0005 was applied by hand with `npm run db:migrate:production`; the dashboard deploy command still needs changing. Production has no users, bookings, orders or payments; no secrets set (Stripe/Resend off), R2 not enabled, no admin yet. `APP_URL` is now a production variable.

## Verified
- `npm run check`: typecheck, ESLint, 168 tests (8 files), production build, `wrangler deploy --dry-run` (default and `CLOUDFLARE_ENV=staging`).
- Client bundle scanned: no secrets, SQL or server code in `build/client`.
- Browser, isolated test environment (:5071, synthetic accounts): every journey in `md/ACCEPTANCE.md` §3 for all four roles, plus staff least-privilege, suspension, launch gates, CSV import/export, payout hold, case assignment.
- Responsive: no horizontal overflow at 390 and 768 on customer, provider, driver and admin pages; desktop at 1280–1440.
- Stage 3 in the browser (:5071, synthetic accounts): remembered postcode (home search validation, header chip, service page, shop delivery check); paid booking → staff replacement → provider confirms → customer approves → confirmed with £15 refund; basket → checkout → test payment → driver accepts, shops, delivers; desktop 1280, tablet 768 and mobile 375 without overflow.
- Stage 2 in the browser (:5071, synthetic accounts): instant request without a budget → provider confirms with arrival time → test payment → on the way → in progress → completed → customer confirms; staff multi-offer, record quote (customer sees no name), replace a paid provider (auto-confirmed), finder clash exclusion, add provider (truthful "email not configured"); admin and provider pages at 375px without overflow.
- Normal local database inspected: zero users, bookings, orders, listings, products, reviews, ledger rows.

## Not verifiable locally (needs the founder's accounts)
- Real Cloudflare deploy (D1/R2 creation, secrets, domain).
- Real Stripe test-mode run: Connect onboarding, hosted checkout, webhook delivery, refund, transfer. Locally these run against the Stripe test double in `tests/stripe-double.ts` only.
- Real email delivery through Resend.
- Founder decisions: policies, launch confirmations, fees, delivery area and windows, verified catalogue prices, first providers and drivers.

## Deliberate choices
- Before a provider is assigned, no customer-facing page, API response or notification names one. Once assigned and before payment, the customer sees the trader's name, legal name, company number and business address; never phone or email. The provider gets the customer's phone only after payment, and contact details are blocked in quotes and pre-payment messages.
- Providers without a business address on their profile aren't matched (anyone approved before migration 0005 must add one).
- Emergencies go to five providers at once, other as-soon-as-possible jobs to three, scheduled jobs to one at a time.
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
