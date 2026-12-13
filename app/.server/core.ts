// Request context, errors, ids, D1 helpers, permissions and shared record writers.

export type StaffRole = "admin" | "operations" | "support";
export type ProfileStatus = "pending" | "approved" | "rejected" | "suspended";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  roles: StaffRole[];
  provider: ProfileStatus | null;
  driver: ProfileStatus | null;
  emailVerified: boolean;
}

export interface Ctx {
  env: Env;
  db: D1Database;
  user: SessionUser | null;
  now: number;
  origin: string; // public origin used for redirects and emailed links
  ip: string;
  waitUntil: (p: Promise<unknown>) => void;
}

export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
    public fields?: Record<string, string>,
  ) {
    super(message);
  }
}
export const bad = (message: string, fields?: Record<string, string>) => new AppError(400, message, fields);
export const forbidden = (message = "You don't have permission to do that.") => new AppError(403, message);
export const notFound = (message = "Not found.") => new AppError(404, message);
export const conflict = (message: string) => new AppError(409, message);
export const unavailable = (message: string) => new AppError(503, message);

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"; // Crockford base32, lower-case
export function newId(prefix: string, length = 20): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let s = "";
  for (const b of bytes) s += ALPHABET[b & 31];
  return `${prefix}_${s}`;
}
/** Short human reference, e.g. SB-7K2M9Q. Uniqueness is enforced by the database. */
export function newRef(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  let s = "";
  for (const b of bytes) s += "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"[b & 31];
  return `${prefix}-${s}`;
}

export function randomToken(bytes = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// D1 helpers — always parameterised.
type Arg = string | number | null;
export const stmt = (db: D1Database, sql: string, ...args: Arg[]) => db.prepare(sql).bind(...args);
export const one = <T = Record<string, unknown>>(db: D1Database, sql: string, ...args: Arg[]) =>
  stmt(db, sql, ...args).first<T>();
export const all = async <T = Record<string, unknown>>(db: D1Database, sql: string, ...args: Arg[]) =>
  (await stmt(db, sql, ...args).all<T>()).results;
export const run = async (db: D1Database, sql: string, ...args: Arg[]) =>
  (await stmt(db, sql, ...args).run()).meta.changes ?? 0;

export function page(input: { page?: number | null }, size = 25) {
  const n = Math.max(1, Math.min(10000, Math.floor(input.page ?? 1)));
  return { limit: size, offset: (n - 1) * size, page: n, size };
}
/** Escape a user search term for a LIKE pattern with ESCAPE '\'. */
export const like = (term: string) => `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// Permissions ---------------------------------------------------------------
export type Capability =
  | "staff" // any staff member
  | "users.view" | "users.manage" | "staff.manage"
  | "applications" | "catalogue" | "taxonomy"
  | "bookings.view" | "bookings.manage" | "orders.view" | "orders.manage"
  | "support" | "requests" | "reviews" | "finance" | "refunds" | "settings" | "audit"
  | "providers.contact"; // a provider's phone and email: only staff who allocate work or manage providers

const ROLE_CAPS: Record<Exclude<StaffRole, "admin">, Capability[]> = {
  operations: ["staff", "users.view", "applications", "catalogue", "taxonomy", "bookings.view", "bookings.manage", "orders.view", "orders.manage", "requests", "reviews", "providers.contact"],
  support: ["staff", "users.view", "bookings.view", "orders.view", "support", "requests", "reviews"],
};

export function rolesCan(roles: StaffRole[], cap: Capability): boolean {
  if (roles.includes("admin")) return true;
  return roles.some((r) => r !== "admin" && ROLE_CAPS[r].includes(cap));
}
export const can = (user: SessionUser | null, cap: Capability): boolean => (user ? rolesCan(user.roles, cap) : false);
export const isStaff = (user: SessionUser | null) => can(user, "staff");

export function requireUser(ctx: Ctx): SessionUser {
  if (!ctx.user) throw new AppError(401, "Please sign in to continue.");
  return ctx.user;
}
export function requireCap(ctx: Ctx, cap: Capability): SessionUser {
  const user = requireUser(ctx);
  if (!can(user, cap)) throw forbidden();
  return user;
}
export function requireProvider(ctx: Ctx): SessionUser {
  const user = requireUser(ctx);
  if (user.provider !== "approved") throw forbidden("An approved provider account is required.");
  return user;
}
export function requireDriver(ctx: Ctx): SessionUser {
  const user = requireUser(ctx);
  if (user.driver !== "approved") throw forbidden("An approved shopper/driver account is required.");
  return user;
}

// Record writers (return statements so callers can batch them atomically) ----
export function auditStmt(ctx: Ctx, action: string, entityType: string | null, entityId: string | null, reason?: string | null, meta?: unknown) {
  return stmt(
    ctx.db,
    "INSERT INTO audit_log (id, actor_id, action, entity_type, entity_id, reason, meta, created_at) VALUES (?,?,?,?,?,?,?,?)",
    newId("aud"), ctx.user?.id ?? null, action, entityType, entityId, reason ?? null, meta === undefined ? null : JSON.stringify(meta), ctx.now,
  );
}
export const audit = (ctx: Ctx, action: string, entityType: string | null, entityId: string | null, reason?: string | null, meta?: unknown) =>
  auditStmt(ctx, action, entityType, entityId, reason, meta).run();

export function eventStmt(ctx: Ctx, entityType: "booking" | "order" | "case" | "request", entityId: string, type: string, note?: string | null, actorId?: string | null) {
  return stmt(
    ctx.db,
    "INSERT INTO events (id, entity_type, entity_id, actor_id, type, note, created_at) VALUES (?,?,?,?,?,?,?)",
    newId("evt"), entityType, entityId, actorId === undefined ? (ctx.user?.id ?? null) : actorId, type, note ?? null, ctx.now,
  );
}

export const emailConfigured = (env: Env) => Boolean(env.RESEND_API_KEY && env.EMAIL_FROM);

/** What a notification is about. Only the kinds in EMAIL_KINDS are also sent by email. */
export type NotifyKind =
  | "booking.accepted" | "booking.declined" | "booking.cancelled" | "booking.quote" | "booking.price_change"
  | "payment.received" | "payment.refunded"
  | "order.assigned" | "order.substitution" | "order.delivered" | "order.cancelled"
  | "support.reply" | "application.decision"
  | "staff.alert";
export const EMAIL_KINDS: ReadonlySet<NotifyKind> = new Set<NotifyKind>([
  "booking.accepted", "booking.declined", "booking.cancelled", "booking.quote", "booking.price_change",
  "payment.received", "payment.refunded",
  "order.assigned", "order.substitution", "order.delivered", "order.cancelled",
  "support.reply", "application.decision",
]);

/**
 * In-app notification. A transaction alert (a kind in EMAIL_KINDS) is also queued for email, but only while an
 * email provider is configured; `deliverNotificationEmails` sends it after the write that created it has committed.
 */
export function notifyStmt(ctx: Ctx, userId: string, title: string, body: string | null, link: string | null, kind: NotifyKind | null = null) {
  return stmt(
    ctx.db,
    "INSERT INTO notifications (id, user_id, title, body, link, created_at, kind, email_state) VALUES (?,?,?,?,?,?,?,?)",
    newId("ntf"), userId, title, body, link, ctx.now, kind, kind && EMAIL_KINDS.has(kind) && emailConfigured(ctx.env) ? "pending" : null,
  );
}

/** Active staff who hold a capability, longest-serving first. */
export async function staffWith(ctx: Pick<Ctx, "db">, cap: Capability, limit = 25): Promise<{ id: string; name: string }[]> {
  const rows = await all<{ id: string; name: string; roles: string }>(
    ctx.db,
    "SELECT u.id, u.name, group_concat(r.role) AS roles FROM user_roles r JOIN users u ON u.id = r.user_id WHERE u.status = 'active' GROUP BY u.id ORDER BY MIN(r.created_at), u.id LIMIT 500");
  return rows.filter((r) => rolesCan(r.roles.split(",") as StaffRole[], cap)).slice(0, limit).map(({ id, name }) => ({ id, name }));
}

/**
 * Tell the staff who can act on something that it needs them: one in-app notification each, for at most 25 people.
 * Someone who already has an unread alert for the same page isn't sent another. Never fails the write it follows.
 */
export async function alertStaff(ctx: Ctx, cap: Capability, title: string, body: string | null, link: string): Promise<void> {
  try {
    const staff = (await staffWith(ctx, cap)).filter((s) => s.id !== ctx.user?.id);
    if (!staff.length) return;
    await ctx.db.batch(staff.map((s) => stmt(
      ctx.db,
      `INSERT INTO notifications (id, user_id, title, body, link, created_at, kind) SELECT ?,?,?,?,?,?,'staff.alert'
       WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE user_id = ? AND link = ? AND kind = 'staff.alert' AND read_at IS NULL)`,
      newId("ntf"), s.id, title, body?.slice(0, 200) ?? null, link, ctx.now, s.id, link)));
  } catch (e) {
    console.error("staff alert failed", title, e instanceof Error ? e.message : e);
  }
}

export function ledgerStmt(ctx: Ctx, ref: string, type: string, entityType: string, entityId: string, amountPence: number, stripeId?: string | null, note?: string | null) {
  return stmt(
    ctx.db,
    "INSERT OR IGNORE INTO ledger (id, ref, type, entity_type, entity_id, amount_pence, stripe_id, note, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
    newId("led"), ref, type, entityType, entityId, amountPence, stripeId ?? null, note ?? null, ctx.now,
  );
}

/** Fixed-window rate limit backed by D1. Throws 429 when the limit is exceeded. */
export async function rateLimit(ctx: Ctx, key: string, max: number, windowSeconds: number): Promise<void> {
  const bucket = Math.floor(ctx.now / (windowSeconds * 1000)) * windowSeconds * 1000; // window start (ms)
  const row = await one<{ count: number }>(
    ctx.db,
    "INSERT INTO rate_limits (key, bucket, count) VALUES (?,?,1) ON CONFLICT(key, bucket) DO UPDATE SET count = count + 1 RETURNING count",
    key, bucket,
  );
  if ((row?.count ?? 0) > max) throw new AppError(429, "Too many attempts. Please wait a few minutes and try again.");
}

export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/** True when a postcode outward code (e.g. "RM9") is covered by a list of prefixes (e.g. ["RM","IG11"]). */
export function areaCovers(prefixes: string[], outward: string): boolean {
  return prefixes.some((p) => {
    if (!outward.startsWith(p)) return false;
    // "E1" must not match "E10"/"EC1": a letters-only prefix must be followed by a digit, a full prefix must match exactly.
    return /\d/.test(p) ? outward === p : /^\d/.test(outward.slice(p.length));
  });
}
