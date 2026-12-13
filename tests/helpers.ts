// Test fixtures. Records are created through the real API wherever an endpoint exists; the only direct
// database writes are things the product deliberately has no public endpoint for (e.g. the first admin).
import { env } from "cloudflare:test";
import { handleApi } from "../app/.server/api";
import { makeCtx } from "../app/.server/auth";
import type { Ctx } from "../app/.server/core";
import { stripeDouble } from "./stripe-double";

export const ORIGIN = "https://test.local";
let seq = 0;
export const uniq = (p = "t") => `${p}${Date.now().toString(36)}${(++seq).toString(36)}`;

export interface ApiResult<T = any> { status: number; ok: boolean; data: T; error?: { message: string; fields?: Record<string, string> } }

export class Client {
  cookie = "";
  userId = "";
  email = "";
  ip = `10.0.${Math.floor(Math.random() * 250)}.${++seq % 250}`;
  headers(extra: Record<string, string> = {}) {
    return { Origin: ORIGIN, "Content-Type": "application/json", "CF-Connecting-IP": this.ip, ...(this.cookie ? { Cookie: this.cookie } : {}), ...extra };
  }
  async call<T = any>(action: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<ApiResult<T>> {
    const res = (await handleApi(new Request(`${ORIGIN}/api/${action}`, { method: "POST", headers: this.headers(headers), body: JSON.stringify(body) }), env))!;
    const setCookie = res.headers.get("Set-Cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0].endsWith("=") ? "" : setCookie.split(";")[0];
    const json = (await res.json()) as { ok: boolean; data: T; error?: ApiResult["error"] };
    return { status: res.status, ok: json.ok, data: json.data, error: json.error };
  }
  /** Call an action that is expected to succeed. */
  async must<T = any>(action: string, body: unknown = {}): Promise<T> {
    const r = await this.call<T>(action, body);
    if (!r.ok) throw new Error(`${action} failed (${r.status}): ${r.error?.message} ${JSON.stringify(r.error?.fields ?? {})}`);
    return r.data;
  }
  async get(path: string): Promise<Response> {
    return (await handleApi(new Request(`${ORIGIN}${path}`, { headers: this.headers() }), env))!;
  }
  /** Server-side context for calling query functions exactly as a page loader would. */
  ctx(): Promise<Ctx> {
    return makeCtx(new Request(`${ORIGIN}/`, { headers: this.headers() }), env);
  }
}

export const anon = () => new Client();

export async function signUp(name = "Test Person"): Promise<Client> {
  const c = new Client();
  c.email = `${uniq("user")}@example.test`;
  const data = await c.must<{ userId: string }>("auth.register", { email: c.email, password: "correct horse battery", name, phone: "07700 900123" });
  c.userId = data.userId;
  return c;
}

/** Staff roles have no public registration path by design; tests grant them directly. */
export async function staff(role: "admin" | "operations" | "support" = "admin"): Promise<Client> {
  const c = await signUp(`${role} tester`);
  await env.DB.prepare("INSERT INTO user_roles (user_id, role, created_at) VALUES (?,?,?)").bind(c.userId, role, Date.now()).run();
  return c;
}

export async function addAddress(c: Client, postcode = "RM9 5XX"): Promise<string> {
  return (await c.must<{ id: string }>("address.save", { label: "Home", line1: "1 Test Street", city: "Dagenham", postcode })).id;
}

const SERVICE_GATES = ["gate_terms", "gate_privacy", "gate_consumer", "gate_insurance", "gate_tax"];
export async function setSetting(admin: Client, key: string, value: unknown) {
  await admin.must("admin.setting.update", { key, value, reason: "test configuration" });
}
/** Policy gates can only be confirmed once the corresponding document is published. */
export async function publishPolicies(admin: Client) {
  for (const slug of ["terms", "privacy", "cancellations"]) await admin.must("admin.policy.save", { slug, body: `Automated-test ${slug} document.`, published: true });
}
export async function openServices(admin: Client) {
  await publishPolicies(admin);
  for (const g of SERVICE_GATES) await setSetting(admin, g, true);
  await setSetting(admin, "services_live", true);
}

export interface ProviderOpts {
  category?: string; listingCategory?: string; pricing?: "fixed" | "hourly" | "quote"; price?: string; areas?: string; online?: boolean;
  urgent?: boolean; urgentPrice?: string; hours?: boolean; stripe?: boolean; name?: string; expires_on?: string; note?: string;
}

/** A provider taken through the real journey: apply → staff approval → working hours → published listing. */
export async function provider(admin: Client, o: ProviderOpts = {}) {
  const c = await signUp(o.name ?? "Pat Provider");
  const category = o.category ?? "cleaning";
  await c.must("provider.apply", { type: "individual", display_name: o.name ?? `Provider ${uniq()}`, legal_name: "Pat Provider", phone: "07700 900456", business_address: "1 Trade Yard, Dagenham, RM9 5XX", base_postcode: "RM9 5XX", uk_wide: false, areas: o.areas ?? "RM, IG11", category_ids: [category] });
  await admin.must("admin.provider.review", { user_id: c.userId, action: "approve", reason: "Identity and references checked" });
  await admin.must("admin.provider.category", { user_id: c.userId, category_id: category, status: "approved", expires_on: o.expires_on ?? "", note: o.note ?? "" });
  if (o.hours !== false) await c.must("provider.availability", { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: "00:00", end: "24:00" })) });
  await c.must("provider.flags", { online: o.online ?? true });
  const pricing = o.pricing ?? "fixed";
  const listing = await c.must<{ id: string }>("listing.save", {
    category_id: o.listingCategory ?? category, title: `Service ${uniq()}`, description: "A real description of the service offered.", pricing_type: pricing,
    price_gbp: pricing === "quote" ? "" : (o.price ?? "50"), min_hours: pricing === "hourly" ? "1" : "", duration_minutes: 60,
    urgent_available: o.urgent ?? false, urgent_price_gbp: o.urgentPrice ?? "",
  });
  await c.must("listing.publish", { id: listing.id, publish: true });
  if (o.stripe !== false) {
    await c.must("stripe.onboard");
    const acct = (await env.DB.prepare("SELECT stripe_account_id AS id FROM provider_profiles WHERE user_id = ?").bind(c.userId).first<{ id: string }>())!.id;
    stripeDouble.activateAccount(acct);
    await c.must("stripe.refresh");
  }
  return { client: c, listingId: listing.id };
}

export const PDF = new TextEncoder().encode("%PDF-1.4\n%test\n");
/** Upload a file through the real upload endpoint, as this account. */
export async function upload(c: Client, purpose: string, bytes: Uint8Array, name = "photo.png", type = "image/png"): Promise<string> {
  const form = new FormData();
  form.set("purpose", purpose);
  form.set("file", new File([bytes as Uint8Array<ArrayBuffer>], name, { type }));
  const res = (await handleApi(new Request(`${ORIGIN}/api/upload`, { method: "POST", headers: { Origin: ORIGIN, Cookie: c.cookie, "CF-Connecting-IP": c.ip }, body: form }), env))!;
  if (res.status !== 200) throw new Error(`upload failed: ${res.status}`);
  return ((await res.json()) as { data: { key: string } }).data.key;
}

/** What a customer asks for to be matched with exactly this listing's kind of work, at no more than its price. */
export async function serviceFor(listingId: string) {
  const l = (await row<{ category_id: string; pricing_type: string; price_pence: number | null }>("SELECT category_id, pricing_type, price_pence FROM listings WHERE id = ?", listingId))!;
  return { category_id: l.category_id, basis: l.pricing_type, max_price_gbp: l.price_pence == null ? "" : (l.price_pence / 100).toFixed(2) };
}

/** Deliver a correctly signed Stripe webhook to the application. */
export async function webhook(type: string, object: unknown, opts: { id?: string; secret?: string; timestamp?: number } = {}): Promise<Response> {
  const { body, header } = await stripeDouble.signedEvent(opts.secret ?? env.STRIPE_WEBHOOK_SECRET!, type, object, opts);
  return (await handleApi(new Request(`${ORIGIN}/api/stripe/webhook`, { method: "POST", headers: { "Stripe-Signature": header, "Content-Type": "application/json" }, body }), env))!;
}

/** The customer completes Stripe Checkout; Stripe then notifies the application by webhook. */
export async function completeCheckout(url: string): Promise<{ id: string; payment_intent: string | null; amount_total: number }> {
  const session = stripeDouble.pay(url.split("/").pop()!);
  const res = await webhook("checkout.session.completed", session);
  if (res.status !== 200) throw new Error(`webhook rejected: ${res.status}`);
  return session;
}

export const row = <T = Record<string, any>>(sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(...args).first<T>();
export const rows = async <T = Record<string, any>>(sql: string, ...args: unknown[]) => (await env.DB.prepare(sql).bind(...args).all<T>()).results;
/** A unique, validly formatted postcode district so tests that share a database never match each other's providers. */
export function zone() {
  const n = ++seq;
  const outward = `Q${String.fromCharCode(65 + (Math.floor(n / 99) % 26))}${(n % 99) + 1}`;
  return { outward, postcode: `${outward} 1AA` };
}
export const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
export const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
