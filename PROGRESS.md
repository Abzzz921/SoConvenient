# SoConvenient — progress log

Concise checkpoints so work can resume without repeating completed tasks.

## Done
- [x] Specs read (`md/`); stack fixed: React Router 7 (SSR) + Cloudflare Workers, D1, R2, Stripe Connect (separate charges and transfers), custom auth (PBKDF2 + hashed session tokens).
- [x] Scaffold, schema (`migrations/0001_schema.sql`), taxonomy/config only (`0002_taxonomy.sql`, no operational data).
- [x] Server layer `app/.server/*`; all mutations via `POST /api/<action>`.
- [x] Brand + design system (`app/app.css`, `app/components/*`), favicon, web manifest.
- [x] Customer site: home, services, listing, provider profile, booking (manual + auto), shop, basket, checkout, search, request, support, about, policies, recruitment pages, auth, account.
- [x] Provider portal, shopper/driver portal, admin dashboard (all routes in `app/routes.ts` exist).
- [x] Backend fixes found during portal work: cancel-after-purchase records receipt cost + driver reimbursement; repeat dispute refunds use a per-review key; blank numbers no longer coerce to 0; settings only cleared explicitly; driver history/earnings visible when ineligible; guest support replies emailed (or truthfully reported as not sent); branch "hours checked" only restamped when hours change.
- [x] Checks at this checkpoint: `tsc` clean, `eslint app` clean, **107 tests passing**, `react-router build` succeeds.
- [x] Isolated E2E harness: `npm run e2e` (`scripts/e2e.mjs`) — throwaway D1/R2 in `.e2e/`, Stripe test double with hosted-checkout/onboarding stand-in on :4242, app on :5199. `scripts/create-admin.mjs` accepts `--persist-to/--config`.

## Browser verification (desktop 1440) — verified so far
- Home, become-a-provider, register, admin bootstrap link → admin account, admin overview.
- Admin: settings/launch (readiness, gates, open bookings dialog), policy editor, fees view, retailer + branch forms (real postcodes.io lookup), delivery area, branch product list, product editor, applications list + detail (document accept, category review, approve).
- Provider: application form, status page, document upload (R2), listing create with photo + publish, availability, go online, Stripe onboarding round trip through the double (webhook + return).
- Public category page shows the published listing.

## Next (not yet done)
- [ ] Browser: customer booking → provider accept → pay (double) → progress → confirm → review; quote and dispute paths.
- [ ] Browser: driver apply/approve; customer basket → checkout → pay; driver accept, shop, substitution, purchase, deliver.
- [ ] Browser: request-anything, support cases, admin bookings/orders/finance/audit, account pages.
- [ ] Mobile (390) and tablet (768) pass on all of the above; console/network error sweep.
- [ ] Polish noted: tables squash narrow columns (email wraps mid-word); 4 stats in a 3-column grid leave an orphan (provider overview, admin overview); icons shrink in the "What we ask of you" list on recruitment pages (add `flex-shrink: 0`); product-editor availability select text is clipped; dialogs without a Cancel button need a close control; `/favicon.ico` should redirect to `/favicon.svg`.
- [ ] `wrangler deploy --dry-run`, client-bundle leak check, no-demo-data scan.
- [ ] README, `.dev.vars.example` review, asset/licence manifest, launch checklist, acceptance mapping, final report.
- [ ] Remove `.e2e/` after verification (synthetic accounts live only there; credentials in `.e2e/accounts.json`).

## Notes
- `.npmrc` has `legacy-peer-deps=true` (npm arborist crash otherwise).
- `compatibility_date` is pinned to what the installed `workerd` supports (2026-08-01).
- Invariant: a partial refund also lowers the agreed total, so `due = total − (paid − refunded)`.
- A failed Stripe refund is never retried under the same key (ambiguous failures could double-refund); staff re-issue with a new key after checking Finance → Exceptions.
- Use Write/Edit or a script file for code containing backslashes or apostrophes; shell heredocs/`node -e` mangle them.
- API validation errors return 422.
