# SoConvenient

A UK marketplace for local services and in-store shopping with delivery. One deployable application:
the customer website, provider portal, shopper/driver portal and administration dashboard share one backend.

- React Router 7 (server-rendered) + TypeScript on Cloudflare Workers
- Cloudflare D1 (database), R2 (uploads), a one-minute cron trigger
- Stripe Connect (separate charges and transfers) for payments and provider payouts
- No demo data: a fresh database contains only the category taxonomy and retailer names (all inactive)

The founder's specification lives in `md/`. Progress notes are in `PROGRESS.md`, asset licences in `ASSETS.md`.

## Run it locally (Windows)

Requirements: Node.js 22 or newer. Nothing else needs installing; the database and file store run locally.

Double-click `start.bat`, or from a terminal:

```powershell
npm install
npm run db:migrate
npm run dev
```

| Address | What it is |
| --- | --- |
| `http://localhost:5070` | The application, on the normal local database (empty until you add real records) |
| `http://localhost:5071` | Isolated test environment (`npm run e2e`): throwaway database in `.e2e/`, safe for synthetic accounts |
| `http://localhost:5072` | Stripe test double used only by the test environment |

All three listen on every network address of the machine, so another device on the same network can open
`http://<this-pc-ip>:5070`. `start.bat` starts 5070 and 5071/5072 in separate visible windows and opens no browser.

### First administrator

There is no default account or password. Create a one-time, expiring set-up link and open it:

```powershell
npm run admin:create -- you@example.com
```

Add `--env staging` or `--env production --url https://your-domain` for a deployed database. Only a hash of the
token is stored; the link lets that person choose their own password and expires after 60 minutes.

### Local secrets

Copy `.dev.vars.example` to `.dev.vars` (git-ignored) and fill in what you have. Everything is optional locally:

| Name | Purpose | If missing |
| --- | --- | --- |
| `STRIPE_SECRET_KEY` | Stripe API key (test-mode key locally) | Paid checkout and provider onboarding are disabled and say so |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for `/api/stripe/webhook` | Webhooks are rejected; payments are not confirmed |
| `RESEND_API_KEY`, `EMAIL_FROM` | Transactional email through Resend | Verification, password-reset and alert emails are not sent, and the UI says so |
| `APP_URL` | Public origin for links in emails and payment return addresses | The address of the current request is used |

## Checks

```powershell
npm run check
```

runs type generation and `tsc`, ESLint, the test suite (Vitest inside the Workers runtime, against an in-memory
D1 and a Stripe test double), a production build and `wrangler deploy --dry-run`. Individual steps: `npm run typecheck`,
`npm run lint`, `npm test`, `npm run build`.

`npm run e2e -- --reset` wipes the isolated test environment. Delete the `.e2e` folder when you have finished testing.

## Layout

| Path | Contents |
| --- | --- |
| `app/routes/` | Pages: public site, `account/`, `provider/`, `driver/`, `admin/` |
| `app/components/`, `app/app.css` | Shared interface components and the design system |
| `app/.server/` | All server code: auth, bookings, orders, payments, catalogue, admin. Never imported by client code |
| `app/.server/api.ts` | Every mutation: `POST /api/<action>`, validated with zod, permission-checked, CSRF-checked |
| `app/shared/` | Pure logic shared by both sides (pricing, formatting) |
| `migrations/` | D1 schema and taxonomy. Additive, applied in order |
| `tests/` | Automated tests and the Stripe test double |
| `workers/app.ts` | Worker entry: request handler, security headers, cron |

## Deploying to Cloudflare

Nothing has been deployed. These steps create billable-capable resources on your Cloudflare account, so run them
yourself when you are ready. Use `staging` first, then repeat with `production`.

1. Sign in: `npx wrangler login`.
2. Create the database and bucket:
   ```powershell
   npx wrangler d1 create soconvenient-staging
   npx wrangler r2 bucket create soconvenient-staging
   ```
3. Paste the database ID that the first command prints into `wrangler.jsonc`, replacing `PASTE_STAGING_D1_DATABASE_ID`.
4. Apply the schema: `npm run db:migrate:staging`.
5. Set secrets (you are prompted for each value; they are never written to the repository):
   ```powershell
   npx wrangler secret put STRIPE_SECRET_KEY --env staging
   npx wrangler secret put STRIPE_WEBHOOK_SECRET --env staging
   npx wrangler secret put RESEND_API_KEY --env staging
   npx wrangler secret put EMAIL_FROM --env staging
   npx wrangler secret put APP_URL --env staging
   ```
6. Build and deploy:
   ```powershell
   $env:CLOUDFLARE_ENV = "staging"; npm run build; npx wrangler deploy
   ```
7. Create the first administrator: `npm run admin:create -- you@example.com --env staging --url https://<staging-address>`.

For production use `soconvenient-production`, `PASTE_PRODUCTION_D1_DATABASE_ID`, `--env production`,
`npm run db:migrate:production` and `$env:CLOUDFLARE_ENV = "production"`. Use live Stripe keys only in production.

The environment is chosen when building (`CLOUDFLARE_ENV`), not when deploying: run `npx wrangler deploy` without `--env`.

### Deploying from GitHub (Workers Builds)

Instead of step 6, Cloudflare can build and deploy on every push. Do steps 1–5 first, and commit the database ID
you pasted into `wrangler.jsonc` (an ID is not a secret).

1. Cloudflare dashboard → Workers & Pages → Create → Import a repository → choose this repository.
2. Settings → Build:
   - Build command: `npm run build`
   - Deploy command: `npx wrangler deploy`
   - Build variables: `CLOUDFLARE_ENV` = `staging` (Node 22 is picked up from `.node-version`)
   - Non-production branch builds: off, so other branches never deploy against the staging database
3. Production branch: `main` for the staging Worker. For production, import the repository a second time with
   `CLOUDFLARE_ENV` = `production` and a separate branch (for example `production`) that you push to only when releasing.

Builds do not change the database. Apply new migrations yourself before pushing code that needs them
(`npm run db:migrate:staging` / `npm run db:migrate:production`); migrations only add, so this order is safe.

GitHub Actions (`.github/workflows/ci.yml`) runs `npm run check` on every push and pull request. It needs no secrets
and deploys nothing.

### Stripe

- Enable Connect (Express accounts) on the Stripe account. Staging uses test-mode keys.
- Add a webhook endpoint at `https://<your-domain>/api/stripe/webhook`, listening to events on your account and on
  connected accounts, for: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
  `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `refund.updated`,
  `refund.failed`, `charge.dispute.created`, `charge.dispute.closed`, `account.updated`.
- Put the endpoint's signing secret in `STRIPE_WEBHOOK_SECRET`.
- Customers pay on Stripe's hosted checkout page. Card details never touch this application.
- Provider money moves only as a Stripe transfer after the customer has paid in full and the job is confirmed complete.

### Email

Create a Resend account, verify the sending domain, and set `RESEND_API_KEY` and `EMAIL_FROM`
(for example `SoConvenient <hello@your-domain>`). Without both, the application sends nothing and reports that plainly.

### Backups and rollback

- D1 keeps point-in-time history: `npx wrangler d1 time-travel info soconvenient-production` and
  `npx wrangler d1 time-travel restore soconvenient-production --timestamp=<time>`.
- Take a dated export before each migration: `npx wrangler d1 export soconvenient-production --remote --output backup.sql`.
- Roll the code back with `npx wrangler rollback --env production`. Migrations only add tables and columns, so the
  previous code version keeps working against the newer schema.
- Uploaded files are in the R2 bucket; enable object versioning or a scheduled copy if you need file recovery.

## Before opening to customers

Checkout stays closed until every item is settled; the administration dashboard (Settings and launch) shows the
live state and enforces it.

- [ ] Stripe live keys and webhook secret set; a real test-mode payment, refund and provider transfer run on staging
- [ ] Resend configured; verification and password-reset emails received
- [ ] Terms, privacy notice and cancellation policy written by the founder and published (Settings → Policy documents)
- [ ] Launch confirmations recorded by the founder: terms, privacy/ICO, cancellations, insurance, tax/VAT, retail agent model
- [ ] Fees and operating settings set: shopping and delivery fees, substitution timeout, offer timeout, driver fee if any
- [ ] Delivery area (postcode districts) and delivery windows defined
- [ ] At least one retailer activated with a published branch, real opening hours and verified shelf prices
- [ ] Regulated categories: eligibility checks written and bookings enabled only where you can verify providers
- [ ] First provider(s) and shopper/driver(s) approved through the real application flow
- [ ] Service bookings and shopping checkout switched open

## Things this application deliberately does not do

- It does not invent prices, stock, availability, reviews, statistics or partnerships. Empty lists stay empty.
- It does not store card details or bank details; Stripe holds them.
- It does not track location in the background. Location is shared only from an open page, with permission, and stops when the job ends.
- It does not pay shoppers/drivers automatically: amounts are recorded, and settlement stays off until the founder enables it.
