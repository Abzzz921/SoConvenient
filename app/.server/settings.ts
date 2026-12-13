// Admin-controlled configuration. A missing row or NULL value means "explicitly unconfigured":
// nothing here silently assumes zero, and unconfirmed commercial decisions are never defaulted.
import { all, emailConfigured, type Ctx } from "./core";

export type SettingType = "pence" | "bool" | "int" | "choice";
export interface SettingDef {
  label: string;
  type: SettingType;
  group: "fees" | "services" | "operations" | "launch";
  help: string;
  choices?: string[];
  /** Operational (non-commercial) default applied when unset. */
  fallback?: number | boolean;
  /** For "int" settings: what the number counts (minutes unless stated) and the largest value accepted (1440 unless stated). */
  unit?: "minutes" | "hours";
  max?: number;
}

export const SETTING_DEFS = {
  grocery_fee_pence: { label: "Grocery shopping and delivery fee", type: "pence", group: "fees", help: "Charged once per grocery order. Confirmed launch rule: from £4.99. Required for grocery checkout." },
  general_fee_pence: { label: "General retail shopping and delivery fee", type: "pence", group: "fees", help: "Charged once per general retail order. Not yet decided — general retail checkout stays closed until set." },
  grocery_min_pence: { label: "Grocery minimum basket (optional)", type: "pence", group: "fees", help: "Optional. When unset there is no minimum." },
  general_min_pence: { label: "General retail minimum basket (optional)", type: "pence", group: "fees", help: "Optional. When unset there is no minimum." },
  driver_fee_pence: { label: "Driver fee per delivered order", type: "pence", group: "fees", help: "Not yet decided. Until set, no driver earnings are recorded." },
  driver_settlement_enabled: { label: "Allow recording driver settlements", type: "bool", group: "fees", help: "Enable only once compensation and worker-status decisions are confirmed.", fallback: false },
  commission_on_materials: { label: "Commission on itemised materials", type: "choice", group: "services", choices: ["yes", "no"], help: "Not yet decided. Until set, providers cannot itemise materials separately from labour." },
  tips_enabled: { label: "Optional tips for providers", type: "bool", group: "services", help: "Tips are never preselected and go 100% to the provider.", fallback: false },
  offer_ttl_minutes: { label: "Scheduled job offer expiry (minutes)", type: "int", group: "operations", help: "How long a provider has to respond before the offer moves on.", fallback: 30 },
  urgent_offer_ttl_minutes: { label: "ASAP/urgent job offer expiry (minutes)", type: "int", group: "operations", help: "Response window for ASAP and urgent offers.", fallback: 5 },
  quote_ttl_minutes: { label: "Quote request expiry (minutes)", type: "int", group: "operations", max: 10080, help: "How long providers have to quote for a scheduled job, and how long a customer can accept a quote for an as-soon-as-possible one.", fallback: 720 },
  substitution_timeout_minutes: { label: "Substitution decision window (minutes)", type: "int", group: "operations", help: "After this the item is removed and refunded — never silently substituted.", fallback: 10 },
  completion_auto_confirm_hours: { label: "Confirm completion automatically after (hours)", type: "int", group: "operations", unit: "hours", max: 720, help: "When a provider marks a job complete and the customer neither confirms nor reports a problem within this many hours, the job is confirmed automatically and the provider is paid as usual. Not set means off: completion is only ever confirmed by the customer or by staff." },
  retail_paused: { label: "Pause all shopping orders", type: "bool", group: "operations", help: "Immediately stops new retail orders.", fallback: false },
  gate_terms: { label: "Terms of service approved", type: "bool", group: "launch", help: "Founder-approved customer and provider terms are published.", fallback: false },
  gate_privacy: { label: "Privacy policy and data protection approved", type: "bool", group: "launch", help: "Privacy notice, lawful bases and ICO registration confirmed.", fallback: false },
  gate_consumer: { label: "Cancellation and refund policy approved", type: "bool", group: "launch", help: "Consumer cancellation/refund rules confirmed.", fallback: false },
  gate_insurance: { label: "Insurance in place", type: "bool", group: "launch", help: "Business, liability and vehicle cover confirmed as appropriate.", fallback: false },
  gate_tax: { label: "Tax and VAT treatment confirmed", type: "bool", group: "launch", help: "VAT registration position and invoicing treatment decided with an adviser.", fallback: false },
  gate_retail_model: { label: "Retail agent/reseller model confirmed", type: "bool", group: "launch", help: "Legal basis for buying goods on customers' behalf decided.", fallback: false },
  services_live: { label: "Service bookings open", type: "bool", group: "launch", help: "Opens booking and payment for services. Requires Stripe and the launch confirmations.", fallback: false },
  retail_live: { label: "Shopping checkout open", type: "bool", group: "launch", help: "Opens retail checkout. Requires Stripe, launch confirmations, fees, coverage and delivery windows.", fallback: false },
} as const satisfies Record<string, SettingDef>;

export type SettingKey = keyof typeof SETTING_DEFS;
export type Settings = { [K in SettingKey]: (typeof SETTING_DEFS)[K]["type"] extends "bool" ? boolean : (typeof SETTING_DEFS)[K]["type"] extends "choice" ? string | null : number | null };

export const SERVICE_GATES: SettingKey[] = ["gate_terms", "gate_privacy", "gate_consumer", "gate_insurance", "gate_tax"];
export const RETAIL_GATES: SettingKey[] = [...SERVICE_GATES, "gate_retail_model"];

export async function getSettings(db: D1Database): Promise<Settings> {
  const rows = await all<{ key: string; value: string | null }>(db, "SELECT key, value FROM settings");
  const raw = new Map(rows.map((r) => [r.key, r.value]));
  const out: Record<string, unknown> = {};
  for (const [key, def] of Object.entries(SETTING_DEFS) as [SettingKey, SettingDef][]) {
    const v = raw.get(key);
    let parsed: unknown = null;
    if (v != null) {
      try {
        parsed = JSON.parse(v);
      } catch {
        parsed = null;
      }
    }
    if (def.type === "bool") out[key] = parsed === true;
    else if (def.type === "choice") out[key] = typeof parsed === "string" && def.choices!.includes(parsed) ? parsed : null;
    else out[key] = typeof parsed === "number" && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : (def.fallback ?? null);
  }
  return out as Settings;
}

export const stripeConfigured = (env: Env) => Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET);
export { emailConfigured };

export interface Readiness {
  ok: boolean;
  blockers: string[];
}

/** Everything that must be true before service bookings can be taken. */
export function servicesReadiness(env: Env, s: Settings, opts: { ignoreLive?: boolean } = {}): Readiness {
  const blockers: string[] = [];
  if (!stripeConfigured(env)) blockers.push("Stripe credentials are not configured.");
  for (const g of SERVICE_GATES) if (!s[g]) blockers.push(`${SETTING_DEFS[g].label}: not confirmed.`);
  if (!opts.ignoreLive && !s.services_live) blockers.push("Service bookings have not been opened by SoConvenient.");
  return { ok: blockers.length === 0, blockers };
}

/** Everything that must be true before a retail order of this kind can be placed. */
export async function retailReadiness(ctx: Pick<Ctx, "env" | "db">, s: Settings, kind: "grocery" | "general" | null, opts: { ignoreLive?: boolean } = {}): Promise<Readiness> {
  const blockers: string[] = [];
  if (!stripeConfigured(ctx.env)) blockers.push("Stripe credentials are not configured.");
  for (const g of RETAIL_GATES) if (!s[g]) blockers.push(`${SETTING_DEFS[g].label}: not confirmed.`);
  if ((kind === "grocery" || kind === null) && s.grocery_fee_pence == null) blockers.push("Grocery shopping and delivery fee is not set.");
  if (kind === "general" && s.general_fee_pence == null) blockers.push("General retail shopping and delivery fee is not set.");
  const counts = await ctx.db
    .prepare("SELECT (SELECT COUNT(*) FROM coverage_areas WHERE active = 1) AS areas, (SELECT COUNT(*) FROM delivery_slots WHERE active = 1 AND capacity > 0) AS slots")
    .first<{ areas: number; slots: number }>();
  if (!counts?.areas) blockers.push("No delivery coverage areas are configured.");
  if (!counts?.slots) blockers.push("No delivery windows are configured.");
  if (!opts.ignoreLive) {
    if (!s.retail_live) blockers.push("Shopping checkout has not been opened by SoConvenient.");
    if (s.retail_paused) blockers.push("Shopping orders are paused.");
  }
  return { ok: blockers.length === 0, blockers };
}
