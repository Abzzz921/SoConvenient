# SoConvenient — progress log

Concise checkpoints so work can resume without repeating completed tasks.

## Done
- [x] Specs read (`md/`); stack fixed: React Router 7 (SSR) + Cloudflare Workers, D1, R2, Stripe Connect (separate charges and transfers), custom auth (PBKDF2 + hashed session tokens).
- [x] Scaffold: `package.json`, Vite/Wrangler/TS config, root `CLAUDE.md`, `.dev.vars.example`.
- [x] Schema `migrations/0001_schema.sql`; taxonomy/config only in `0002_taxonomy.sql` (no operational data).
- [x] Server layer `app/.server/*` (auth, settings/launch gates, providers, bookings, retail, orders, payments, comms, uploads, admin, api).
- [x] Test harness on the real Workers runtime (`@cloudflare/vitest-pool-workers`, in-memory D1/R2, Stripe API double for tests only).
- [x] Backend suites: pricing, auth/permissions, services, retail, payments/webhooks, misc — 102 tests passing.
- [x] ESLint config; `scripts/create-admin.mjs` (one-time bootstrap link).

## Next
- [ ] Brand + design system (`app/app.css`, fonts, icons, artwork), root layout, shared UI components.
- [ ] Customer site, booking flow, basket/checkout, account.
- [ ] Provider portal, driver portal, admin dashboard.
- [ ] Browser verification (390 / 768 / 1440), isolated E2E database + Stripe double server.
- [ ] README, launch checklist, asset manifest, acceptance mapping, final report.

## Notes
- `.npmrc` has `legacy-peer-deps=true` (npm arborist crash otherwise).
- `compatibility_date` is pinned to what the installed `workerd` supports (2026-08-01).
- Invariant: a partial refund also lowers the agreed total, so `due = total − (paid − refunded)`.
- Staff refunds: Stripe first, then totals drop by what was actually refunded.
- Transfers: one row per booking, atomic claim per attempt, new idempotency key per attempt.
