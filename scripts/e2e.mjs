#!/usr/bin/env node
// Isolated browser/E2E environment. TEST USE ONLY.
//
// Starts the real application against a throwaway local database and file store in `.e2e/` (git-ignored),
// with Stripe traffic pointed at the in-memory test double from `tests/stripe-double.ts`. Nothing here touches
// the normal development database, a real Stripe account or any real customer.
//
//   npm run e2e            start (keeps existing .e2e state)
//   npm run e2e -- --reset wipe .e2e state first
//
// App: http://<any address of this machine>:5071   Stripe double (hosted checkout / onboarding stand-in): :5072
// Override with E2E_APP_PORT / E2E_STRIPE_PORT. Both listen on every address (0.0.0.0) so other devices on the
// local network can open them too.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const APP_PORT = Number(process.env.E2E_APP_PORT ?? 5071);
const STRIPE_PORT = Number(process.env.E2E_STRIPE_PORT ?? 5072);
const HOST = "0.0.0.0";
const APP = `http://127.0.0.1:${APP_PORT}`; // server-to-server only (webhook delivery)
const WEBHOOK_SECRET = "whsec_e2e_isolated_double";
const dir = `${root}.e2e`;

if (process.argv.includes("--reset")) rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });

// A Wrangler config of its own, so test-only values never sit in the project's real configuration.
const config = `${dir}/wrangler.jsonc`;
writeFileSync(config, JSON.stringify({
  name: "soconvenient-e2e",
  main: "../workers/app.ts",
  compatibility_date: "2026-08-01",
  compatibility_flags: ["nodejs_compat"],
  // No APP_URL: links and payment return addresses follow whichever address the browser used.
  vars: {
    APP_ENV: "e2e",
    POSTCODE_LOOKUP_URL: "https://api.postcodes.io",
    STRIPE_SECRET_KEY: "sk_test_e2e_isolated_double",
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_API_HOST: `127.0.0.1:${STRIPE_PORT}`,
  },
  d1_databases: [{ binding: "DB", database_name: "soconvenient-e2e", database_id: "e2e", migrations_dir: "../migrations" }],
  r2_buckets: [{ binding: "BUCKET", bucket_name: "soconvenient-e2e" }],
}, null, 2));

const wrangler = `${root}node_modules/wrangler/bin/wrangler.js`;
const migrate = spawnSync(process.execPath, [wrangler, "d1", "migrations", "apply", "DB", "--local", "--persist-to", `${dir}/state`, "-c", config], { stdio: "inherit", cwd: root, env: { ...process.env, CI: "1" } });
if (migrate.status !== 0) process.exit(migrate.status ?? 1);

// Stripe double -------------------------------------------------------------------------------------
const { StripeDouble } = await import("../tests/stripe-double.ts");
const stripe = new StripeDouble();
stripe.checkoutBase = `http://127.0.0.1:${STRIPE_PORT}`;

// The double keeps its state in memory, so after a restart it would no longer know the payout accounts that the
// kept test database refers to. Re-register them as the database last recorded them.
{
  const known = spawnSync(process.execPath, [wrangler, "d1", "execute", "DB", "--local", "--persist-to", `${dir}/state`, "-c", config, "--json", "--command", "SELECT stripe_account_id AS id, stripe_transfers_enabled AS t, stripe_payouts_enabled AS p FROM provider_profiles WHERE stripe_account_id IS NOT NULL"], { encoding: "utf8", cwd: root });
  try {
    for (const a of JSON.parse(known.stdout)[0].results) {
      stripe.accounts.set(a.id, { id: a.id, object: "account", details_submitted: !!a.t, payouts_enabled: !!a.p, capabilities: { transfers: a.t ? "active" : "inactive", card_payments: a.t ? "active" : "inactive" } });
    }
  } catch { /* fresh database: nothing to restore */ }
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const page = (title, body) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<body style="font:16px/1.5 system-ui;max-width:520px;margin:48px auto;padding:0 20px">
<p style="background:#fff3cd;padding:10px 14px;border-radius:8px"><b>Stripe test double.</b> Isolated E2E environment only. No real payment, card or bank account is involved.</p>
<h1 style="font-size:1.4rem">${esc(title)}</h1>${body}</body>`;
const button = "font:inherit;padding:10px 18px;border-radius:8px;border:1px solid #222;background:#222;color:#fff;cursor:pointer";

async function deliver(type, object) {
  const { body, header } = await stripe.signedEvent(WEBHOOK_SECRET, type, object);
  const res = await fetch(`${APP}/api/stripe/webhook`, { method: "POST", headers: { "Stripe-Signature": header, "Content-Type": "application/json" }, body });
  if (!res.ok) console.error(`[stripe-double] webhook ${type} was rejected: ${res.status}`);
}
const read = (req) => new Promise((resolve) => {
  let data = "";
  req.on("data", (c) => (data += c));
  req.on("end", () => resolve(data));
});

createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${STRIPE_PORT}`);
  const html = (status, text) => res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" }).end(text);
  const go = (to) => res.writeHead(303, { Location: to }).end();
  try {
    if (url.pathname.startsWith("/v1/")) {
      const out = await stripe.handle(req.method, url.pathname, await read(req), req.headers["idempotency-key"] ?? null);
      // The app calls this double on 127.0.0.1, but the hosted pages must open on the address the browser is using,
      // which the return address the app supplied tells us.
      const link = out.body?.url;
      if (typeof link === "string" && link.startsWith(stripe.checkoutBase)) {
        const hint = out.body.success_url ?? new URL(link).searchParams.get("return");
        try {
          const to = new URL(link);
          to.hostname = new URL(hint).hostname;
          out.body.url = to.toString();
        } catch { /* no usable hint: keep 127.0.0.1 */ }
      }
      return res.writeHead(out.status, { "Content-Type": "application/json", "Request-Id": `req_e2e_${Date.now()}` }).end(JSON.stringify(out.body));
    }
    let m;
    if ((m = /^\/pay\/(\w+)$/.exec(url.pathname))) {
      const session = stripe.sessions.get(m[1]);
      if (!session) return html(404, page("Unknown checkout session", ""));
      if (req.method === "POST") {
        const form = new URLSearchParams(await read(req));
        if (form.get("do") === "pay" && session.status === "open") {
          stripe.pay(session.id);
          // ?webhook=off leaves the application to learn of the payment from its return page alone.
          if (url.searchParams.get("webhook") !== "off") await deliver("checkout.session.completed", session);
          return go(session.success_url);
        }
        return go(session.cancel_url);
      }
      return html(200, page(`Pay £${(session.amount_total / 100).toFixed(2)}`, session.status !== "open" ? `<p>This session is ${esc(session.status)}.</p>` : `
        <form method="post"><button name="do" value="pay" style="${button}">Pay £${(session.amount_total / 100).toFixed(2)}</button>
        <button name="do" value="cancel" style="${button};background:#fff;color:#222">Cancel and go back</button></form>`));
    }
    if ((m = /^\/onboard\/(\w+)$/.exec(url.pathname))) {
      const back = url.searchParams.get("return") ?? APP;
      if (req.method === "POST") {
        await deliver("account.updated", stripe.activateAccount(m[1]));
        return go(back);
      }
      return html(200, page("Payout account onboarding", `<form method="post"><button style="${button}">Complete onboarding</button></form><p><a href="${esc(back)}">Leave without finishing</a></p>`));
    }
    if (url.pathname === "/express") return html(200, page("Payout dashboard", "<p>The real link opens the provider's Stripe Express dashboard.</p>"));
    html(404, page("Not found", ""));
  } catch (e) {
    console.error("[stripe-double]", e);
    html(500, page("Stripe double error", `<pre>${esc(e?.message ?? e)}</pre>`));
  }
}).listen(STRIPE_PORT, HOST, () => console.log(`[stripe-double] listening on port ${STRIPE_PORT} (all addresses)`));

// Application ---------------------------------------------------------------------------------------
const cli = `${root}node_modules/@react-router/dev/bin.js`;
const app = spawn(process.execPath, [cli, "dev", "--host", HOST, "--port", String(APP_PORT), "--strictPort"], {
  stdio: "inherit", cwd: root,
  env: { ...process.env, SOCO_PERSIST: `${dir}/state`, SOCO_WRANGLER_CONFIG: config },
});
const stop = () => { app.kill(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
app.on("exit", (code) => process.exit(code ?? 0));
