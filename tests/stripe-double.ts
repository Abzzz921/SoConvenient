// An in-memory stand-in for the subset of the Stripe API this application calls.
// TEST USE ONLY: it is loaded by the automated tests and by the isolated browser E2E server,
// never by the application. It checks amounts and idempotency keys the way Stripe does so the
// application's real request/response handling is exercised.

type Obj = Record<string, unknown>;
interface Session { id: string; object: "checkout.session"; url: string; status: "open" | "complete" | "expired"; payment_status: "unpaid" | "paid"; amount_total: number; currency: string; client_reference_id: string | null; metadata: Obj; payment_intent: string | null; success_url: string; cancel_url: string; transfer_group: string | null }

function setPath(target: Obj, key: string, value: string) {
  const parts = key.replace(/\]/g, "").split("[");
  let node: Obj = target;
  parts.forEach((part, i) => {
    if (i === parts.length - 1) node[part] = value;
    else node = (node[part] ??= {}) as Obj;
  });
}
function parseForm(body: string): Obj {
  const out: Obj = {};
  for (const [k, v] of new URLSearchParams(body)) setPath(out, k, v);
  return out;
}
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export class StripeDouble {
  private n = 0;
  sessions = new Map<string, Session>();
  intents = new Map<string, { id: string; amount: number; refunded: number; latest_charge: string }>();
  refunds: { id: string; payment_intent: string; amount: number }[] = [];
  transfers = new Map<string, { id: string; amount: number; destination: string; reversed: number; source_transaction: string | null }>();
  accounts = new Map<string, { id: string; object: "account"; details_submitted: boolean; payouts_enabled: boolean; capabilities: { transfers: string; card_payments: string } }>();
  private idempotent = new Map<string, { status: number; body: unknown }>();
  calls: { method: string; path: string }[] = [];
  failNext: { refund?: boolean; transfer?: boolean } = {};
  checkoutBase = "https://checkout.stripe.test";

  private id = (prefix: string) => `${prefix}_test_${(++this.n).toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
  private error = (status: number, message: string) => ({ status, body: { error: { type: "invalid_request_error", message } } });

  /** Simulate the customer completing (or not) the hosted checkout page. */
  pay(sessionId: string, overrides: Partial<Pick<Session, "amount_total" | "currency">> = {}): Session {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`Unknown session ${sessionId}`);
    const pi = this.id("pi");
    this.intents.set(pi, { id: pi, amount: s.amount_total, refunded: 0, latest_charge: this.id("ch") });
    Object.assign(s, { status: "complete", payment_status: "paid", payment_intent: pi, ...overrides });
    return s;
  }
  activateAccount(accountId: string) {
    const a = this.accounts.get(accountId);
    if (!a) throw new Error(`Unknown account ${accountId}`);
    Object.assign(a, { details_submitted: true, payouts_enabled: true, capabilities: { transfers: "active", card_payments: "active" } });
    return a;
  }

  /** Build a webhook delivery signed exactly as Stripe signs it. */
  async signedEvent(secret: string, type: string, object: unknown, opts: { id?: string; timestamp?: number } = {}) {
    const body = JSON.stringify({ id: opts.id ?? this.id("evt"), object: "event", type, data: { object }, created: Math.floor(Date.now() / 1000) });
    const t = opts.timestamp ?? Math.floor(Date.now() / 1000);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)));
    return { body, header: `t=${t},v1=${sig}` };
  }

  private route(method: string, path: string, p: Obj): { status: number; body: unknown } {
    let m: RegExpExecArray | null;
    if (method === "POST" && path === "/v1/checkout/sessions") {
      const items = Object.values((p.line_items ?? {}) as Record<string, { quantity: string; price_data: { unit_amount: string; currency: string } }>);
      if (!items.length) return this.error(400, "line_items required");
      const id = this.id("cs");
      const session: Session = {
        id, object: "checkout.session", url: `${this.checkoutBase}/pay/${id}`, status: "open", payment_status: "unpaid",
        amount_total: items.reduce((s, i) => s + Number(i.price_data.unit_amount) * Number(i.quantity), 0), currency: items[0].price_data.currency,
        client_reference_id: (p.client_reference_id as string) ?? null, metadata: (p.metadata as Obj) ?? {}, payment_intent: null,
        success_url: String(p.success_url), cancel_url: String(p.cancel_url), transfer_group: ((p.payment_intent_data as Obj)?.transfer_group as string) ?? null,
      };
      this.sessions.set(id, session);
      return { status: 200, body: session };
    }
    if ((m = /^\/v1\/checkout\/sessions\/(\w+)(\/expire)?$/.exec(path))) {
      const s = this.sessions.get(m[1]);
      if (!s) return this.error(404, "No such checkout session");
      if (m[2]) {
        if (s.status !== "open") return this.error(400, "Only open sessions can be expired");
        s.status = "expired";
      }
      return { status: 200, body: s };
    }
    if (method === "GET" && (m = /^\/v1\/payment_intents\/(\w+)$/.exec(path))) {
      const pi = this.intents.get(m[1]);
      return pi ? { status: 200, body: { id: pi.id, object: "payment_intent", amount: pi.amount, latest_charge: pi.latest_charge } } : this.error(404, "No such payment_intent");
    }
    if (method === "POST" && path === "/v1/refunds") {
      const pi = this.intents.get(String(p.payment_intent));
      const amount = Number(p.amount);
      if (!pi) return this.error(404, "No such payment_intent");
      if (this.failNext.refund) {
        this.failNext.refund = false;
        return this.error(402, "Refund failed (simulated processor failure)");
      }
      if (amount <= 0 || pi.refunded + amount > pi.amount) return this.error(400, "Refund amount exceeds the remaining charge");
      pi.refunded += amount;
      const refund = { id: this.id("re"), object: "refund", status: "succeeded", amount, payment_intent: pi.id };
      this.refunds.push(refund);
      return { status: 200, body: refund };
    }
    if (method === "POST" && path === "/v1/transfers") {
      if (this.failNext.transfer) {
        this.failNext.transfer = false;
        return this.error(400, "Insufficient available funds (simulated)");
      }
      const account = this.accounts.get(String(p.destination));
      if (!account || account.capabilities.transfers !== "active") return this.error(400, "Destination account cannot receive transfers");
      const t = { id: this.id("tr"), object: "transfer", amount: Number(p.amount), destination: account.id, reversed: 0, source_transaction: (p.source_transaction as string) ?? null };
      this.transfers.set(t.id, t);
      return { status: 200, body: t };
    }
    if (method === "POST" && (m = /^\/v1\/transfers\/(\w+)\/reversals$/.exec(path))) {
      const t = this.transfers.get(m[1]);
      const amount = Number(p.amount);
      if (!t || t.reversed + amount > t.amount) return this.error(400, "Reversal exceeds the transfer");
      t.reversed += amount;
      return { status: 200, body: { id: this.id("trr"), object: "transfer_reversal", amount, transfer: t.id } };
    }
    if (method === "POST" && path === "/v1/accounts") {
      const a = { id: this.id("acct"), object: "account" as const, details_submitted: false, payouts_enabled: false, capabilities: { transfers: "inactive", card_payments: "inactive" } };
      this.accounts.set(a.id, a);
      return { status: 200, body: a };
    }
    if (method === "GET" && (m = /^\/v1\/accounts\/(\w+)$/.exec(path))) {
      const a = this.accounts.get(m[1]);
      return a ? { status: 200, body: a } : this.error(404, "No such account");
    }
    if (method === "POST" && path === "/v1/account_links") return { status: 200, body: { object: "account_link", url: `${this.checkoutBase}/onboard/${p.account}?return=${encodeURIComponent(String(p.return_url))}` } };
    if (method === "POST" && /^\/v1\/accounts\/\w+\/login_links$/.test(path)) return { status: 200, body: { object: "login_link", url: `${this.checkoutBase}/express` } };
    return this.error(404, `Stripe double does not implement ${method} ${path}`);
  }

  async handle(method: string, path: string, body: string, idempotencyKey: string | null): Promise<{ status: number; body: unknown }> {
    this.calls.push({ method, path });
    if (idempotencyKey && this.idempotent.has(idempotencyKey)) return this.idempotent.get(idempotencyKey)!;
    const result = this.route(method, path, parseForm(body));
    if (idempotencyKey && result.status < 500) this.idempotent.set(idempotencyKey, result);
    return result;
  }

  async fetch(url: URL, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    const result = await this.handle((init.method ?? "GET").toUpperCase(), url.pathname, typeof init.body === "string" ? init.body : "", headers.get("Idempotency-Key"));
    return new Response(JSON.stringify(result.body), { status: result.status, headers: { "Content-Type": "application/json", "Request-Id": `req_${++this.n}` } });
  }
}

export const stripeDouble = new StripeDouble();
