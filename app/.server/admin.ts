// Staff/admin operations. Every sensitive change writes an audit record with the actor and reason.
import { INVITED, revokeSessionsStmt, sendInvitation } from "./auth";
import { AppError, all, audit, auditStmt, bad, can, conflict, like, newId, notFound, notifyStmt, one, page, parseJson, run, stmt, type Ctx, type StaffRole, requireCap } from "./core";
import { DOCUMENT_KINDS, saveProviderApplication, storeDocument, type ProviderApplication } from "./providers";
import { settleHeldFor } from "./payments";
import { slugify, toCsv } from "./retail";
import { RETAIL_GATES, SERVICE_GATES, SETTING_DEFS, emailConfigured, getSettings, retailReadiness, servicesReadiness, stripeConfigured, type SettingDef, type SettingKey } from "./settings";

// Overview --------------------------------------------------------------------
export async function overview(ctx: Ctx) {
  requireCap(ctx, "staff");
  const soon = ctx.now + 30 * 86_400_000;
  const [counts, bookings, orders, money, queue] = await Promise.all([
    one<Record<string, number>>(
      ctx.db,
      `SELECT
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COUNT(*) FROM provider_profiles WHERE status = 'approved') AS providers,
        (SELECT COUNT(*) FROM provider_profiles WHERE status = 'pending') AS providers_pending,
        (SELECT COUNT(*) FROM provider_categories x JOIN provider_profiles p ON p.user_id = x.provider_id WHERE x.status = 'pending' AND p.status = 'approved') AS categories_pending,
        (SELECT COUNT(*) FROM driver_profiles WHERE status = 'approved') AS drivers,
        (SELECT COUNT(*) FROM driver_profiles WHERE status = 'pending') AS drivers_pending,
        (SELECT COUNT(*) FROM listings WHERE status = 'published') AS listings,
        (SELECT COUNT(*) FROM products WHERE status = 'published') AS products,
        (SELECT COUNT(*) FROM bookings WHERE status = 'unassigned') AS bookings_unassigned,
        (SELECT COUNT(*) FROM bookings WHERE status = 'matching') AS bookings_matching,
        (SELECT COUNT(*) FROM bookings WHERE status = 'quote_requested') AS quotes_awaited,
        (SELECT COUNT(*) FROM bookings WHERE status = 'quoted') AS quotes_to_compare,
        (SELECT COUNT(*) FROM bookings WHERE status = 'accepted') AS bookings_payment_due,
        (SELECT COUNT(*) FROM bookings WHERE status = 'confirmed') AS bookings_confirmed,
        (SELECT COUNT(*) FROM bookings WHERE status IN ('en_route','in_progress')) AS bookings_live,
        (SELECT COUNT(*) FROM bookings WHERE status = 'disputed') AS bookings_disputed,
        (SELECT COUNT(*) FROM bookings WHERE transfer_status = 'blocked') AS transfers_blocked,
        (SELECT COUNT(*) FROM bookings WHERE status = 'completed' AND customer_confirmed_at IS NULL) AS awaiting_confirmation,
        (SELECT COUNT(*) FROM orders WHERE status = 'placed' AND driver_id IS NULL) AS orders_unassigned,
        (SELECT COUNT(*) FROM orders WHERE status = 'awaiting_substitution') AS orders_awaiting_sub,
        (SELECT COUNT(*) FROM refunds r WHERE r.status = 'failed' AND r.created_at > ?1) AS refunds_failed,
        (SELECT COUNT(*) FROM audit_log WHERE action IN ('payment.mismatch','refund.incomplete','transfer.reversal_failed','payment.dispute_opened') AND created_at > ?1) AS payment_alerts,
        (SELECT COUNT(*) FROM support_cases WHERE status != 'resolved') AS cases_open,
        (SELECT COUNT(*) FROM custom_requests WHERE status = 'new') AS requests_new,
        (SELECT COUNT(*) FROM reviews WHERE reported_at IS NOT NULL AND status = 'published' AND moderated_by IS NULL) AS reviews_reported,
        (SELECT COUNT(*) FROM documents WHERE status = 'submitted' AND removed_at IS NULL) AS documents_pending,
        (SELECT COUNT(*) FROM provider_profiles WHERE payout_hold_reason IS NOT NULL) AS providers_on_payout_hold,
        ((SELECT COUNT(*) FROM bookings WHERE status = 'cancelled' AND paid_pence + tip_pence - refunded_pence > 0) + (SELECT COUNT(*) FROM orders WHERE status = 'cancelled' AND paid_pence - refunded_pence > 0)) AS cancelled_unrefunded,
        (SELECT COUNT(*) FROM provider_categories WHERE status = 'approved' AND expires_at IS NOT NULL AND expires_at < ?2) AS approvals_expiring`,
      ctx.now - 30 * 86_400_000, soon),
    all<{ status: string; n: number }>(ctx.db, "SELECT status, COUNT(*) AS n FROM bookings GROUP BY status"),
    all<{ status: string; n: number }>(ctx.db, "SELECT status, COUNT(*) AS n FROM orders GROUP BY status"),
    all<{ type: string; total: number }>(ctx.db, "SELECT type, COALESCE(SUM(amount_pence), 0) AS total FROM ledger GROUP BY type"),
    // Service requests a person should look at now: nobody to allocate, a reported problem, an emergency still open,
    // or a paid booking whose replacement provider the customer hasn't approved yet.
    all<{ id: string; ref: string; status: string; urgent: number; timing: string; start_at: number; created_at: number; category: string; area: string; approval: number }>(
      ctx.db,
      `SELECT b.id, b.ref, b.status, b.urgent, b.timing, b.start_at, b.created_at, c.name AS category, b.addr_city || ', ' || b.addr_outward AS area,
         (b.status = 'accepted' AND b.paid_pence > 0) AS approval
       FROM bookings b JOIN categories c ON c.id = b.category_id
       WHERE b.status IN ('unassigned','disputed') OR (b.status = 'accepted' AND b.paid_pence > 0) OR (b.urgent = 1 AND b.provider_id IS NULL AND b.status IN ('matching','quote_requested','quoted'))
       ORDER BY b.urgent DESC, b.created_at LIMIT 10`),
  ]);
  const m = Object.fromEntries(money.map((r) => [r.type, r.total]));
  const settings = await getSettings(ctx.db);
  const revenue = (m.commission ?? 0) + (m.retail_margin ?? 0) + (m.retail_fee ?? 0);
  return {
    counts: counts!, bookings, orders, queue,
    money: {
      gross: m.payment ?? 0, refunds: -(m.refund ?? 0), transfers: -((m.transfer ?? 0) + (m.transfer_reversal ?? 0)),
      commission: m.commission ?? 0, retailMargin: m.retail_margin ?? 0, retailFees: m.retail_fee ?? 0, revenue,
      receiptCosts: -(m.receipt_cost ?? 0), driverFees: -(m.driver_fee ?? 0), disputes: -(m.dispute ?? 0),
      netBeforeUnrecordedCosts: revenue + (m.driver_fee ?? 0) + (m.dispute ?? 0),
    },
    config: {
      stripe: stripeConfigured(ctx.env), email: emailConfigured(ctx.env),
      services: servicesReadiness(ctx.env, settings), grocery: await retailReadiness(ctx, settings, "grocery"), general: await retailReadiness(ctx, settings, "general"),
    },
  };
}

// Users -----------------------------------------------------------------------
export async function listUsers(ctx: Ctx, input: { q?: string | null; filter?: string | null; page?: number | null }) {
  requireCap(ctx, "users.view");
  const pg = page(input, 30);
  const where: string[] = [];
  const args: (string | number)[] = [];
  const restricted = !can(ctx.user, "providers.contact");
  const isProvider = "EXISTS (SELECT 1 FROM provider_profiles p WHERE p.user_id = u.id)";
  if (input.q) {
    // Without access to provider contact details, a provider can't be found (or confirmed) by email address.
    where.push(`(u.name LIKE ? ESCAPE '\\' OR (u.email LIKE ? ESCAPE '\\'${restricted ? ` AND NOT ${isProvider}` : ""}))`);
    args.push(like(input.q.slice(0, 80)), like(input.q.slice(0, 80)));
  }
  if (input.filter === "staff") where.push("EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id)");
  else if (input.filter === "suspended") where.push("u.status = 'suspended'");
  else if (input.filter === "providers") where.push("EXISTS (SELECT 1 FROM provider_profiles p WHERE p.user_id = u.id)");
  else if (input.filter === "drivers") where.push("EXISTS (SELECT 1 FROM driver_profiles d WHERE d.user_id = u.id)");
  const items = await all<{ id: string; name: string; email: string; status: string; account_type: string; created_at: number; roles: string | null; provider: string | null; driver: string | null }>(
    ctx.db,
    `SELECT u.id, u.name, u.email, u.status, u.account_type, u.created_at,
      (SELECT group_concat(role) FROM user_roles r WHERE r.user_id = u.id) AS roles,
      (SELECT status FROM provider_profiles p WHERE p.user_id = u.id) AS provider, (SELECT status FROM driver_profiles d WHERE d.user_id = u.id) AS driver
     FROM users u ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
    ...args, pg.limit + 1, pg.offset);
  return { items: items.slice(0, pg.limit).map((u) => (restricted && u.provider ? { ...u, email: null } : u)), page: pg.page, hasMore: items.length > pg.limit };
}

export async function getUser(ctx: Ctx, id: string) {
  requireCap(ctx, "users.view");
  const user = await one<{ id: string; name: string; email: string; phone: string | null; status: string; account_type: string; business_name: string | null; email_verified_at: number | null; created_at: number }>(
    ctx.db, "SELECT id, name, email, phone, status, account_type, business_name, email_verified_at, created_at FROM users WHERE id = ?", id);
  if (!user) throw notFound();
  const [roles, provider, driver, stats, history] = await Promise.all([
    all<{ role: StaffRole }>(ctx.db, "SELECT role FROM user_roles WHERE user_id = ?", id),
    one<{ status: string; display_name: string }>(ctx.db, "SELECT status, display_name FROM provider_profiles WHERE user_id = ?", id),
    one<{ status: string; is_staff_shopper: number }>(ctx.db, "SELECT status, is_staff_shopper FROM driver_profiles WHERE user_id = ?", id),
    one<{ bookings: number; orders: number; cases: number }>(ctx.db, "SELECT (SELECT COUNT(*) FROM bookings WHERE customer_id = ?1) AS bookings, (SELECT COUNT(*) FROM orders WHERE customer_id = ?1) AS orders, (SELECT COUNT(*) FROM support_cases WHERE user_id = ?1) AS cases", id),
    all<{ action: string; reason: string | null; created_at: number; actor: string | null }>(ctx.db, "SELECT a.action, a.reason, a.created_at, u.name AS actor FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE a.entity_type IN ('user','provider','driver') AND a.entity_id = ? ORDER BY a.created_at DESC LIMIT 50", id),
  ]);
  const restricted = !!provider && !can(ctx.user, "providers.contact");
  return { user: restricted ? { ...user, email: null, phone: null } : user, contactRestricted: restricted, roles: roles.map((r) => r.role), provider, driver, stats: stats!, history };
}

export async function setUserStatus(ctx: Ctx, input: { user_id: string; status: "active" | "suspended"; reason: string }) {
  if (input.user_id === ctx.user!.id) throw bad("You can't change your own account status.");
  const changed = await run(ctx.db, "UPDATE users SET status = ? WHERE id = ? AND status != ?", input.status, input.user_id, input.status);
  if (!changed) throw conflict("The account already has that status.");
  await ctx.db.batch([
    auditStmt(ctx, input.status === "suspended" ? "user.suspend" : "user.reactivate", "user", input.user_id, input.reason),
    ...(input.status === "suspended" ? [
      revokeSessionsStmt(ctx, input.user_id),
      stmt(ctx.db, "UPDATE provider_profiles SET online = 0 WHERE user_id = ?", input.user_id),
      stmt(ctx.db, "UPDATE driver_profiles SET available = 0 WHERE user_id = ?", input.user_id),
    ] : []),
  ]);
  return {};
}

export async function setUserRole(ctx: Ctx, input: { user_id: string; role: StaffRole; grant: boolean; reason: string }) {
  if (!(await one(ctx.db, "SELECT 1 FROM users WHERE id = ?", input.user_id))) throw notFound();
  if (!input.grant && input.role === "admin") {
    const admins = await one<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM user_roles r JOIN users u ON u.id = r.user_id WHERE r.role = 'admin' AND u.status = 'active'");
    if ((admins?.n ?? 0) <= 1) throw bad("At least one active administrator must remain.");
  }
  await ctx.db.batch([
    input.grant
      ? stmt(ctx.db, "INSERT OR IGNORE INTO user_roles (user_id, role, granted_by, created_at) VALUES (?,?,?,?)", input.user_id, input.role, ctx.user!.id, ctx.now)
      : stmt(ctx.db, "DELETE FROM user_roles WHERE user_id = ? AND role = ?", input.user_id, input.role),
    auditStmt(ctx, input.grant ? "role.grant" : "role.revoke", "user", input.user_id, input.reason, { role: input.role }),
    ...(input.grant ? [] : [revokeSessionsStmt(ctx, input.user_id)]),
  ]);
  return {};
}

// Applications ------------------------------------------------------------------
export async function listApplications(ctx: Ctx, input: { kind: "provider" | "driver"; status?: string | null; q?: string | null; page?: number | null }) {
  requireCap(ctx, "applications");
  const pg = page(input, 25);
  const status = input.status && ["pending", "approved", "rejected", "suspended"].includes(input.status) ? input.status : null;
  const table = input.kind === "provider" ? "provider_profiles" : "driver_profiles";
  const nameCol = input.kind === "provider" ? "p.display_name" : "p.legal_name";
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (status) {
    where.push("p.status = ?");
    args.push(status);
  }
  if (input.q) {
    where.push(`(${nameCol} LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')`);
    args.push(like(input.q.slice(0, 80)), like(input.q.slice(0, 80)));
  }
  const items = await all<{ user_id: string; name: string; email: string; status: string; submitted_at: number; docs_pending: number; extra: number | null }>(
    ctx.db,
    `SELECT p.user_id, ${nameCol} AS name, u.email, p.status, p.submitted_at,
      (SELECT COUNT(*) FROM documents d WHERE d.user_id = p.user_id AND d.context = '${input.kind}' AND d.status = 'submitted' AND d.removed_at IS NULL) AS docs_pending,
      ${input.kind === "provider" ? "(SELECT COUNT(*) FROM provider_categories x WHERE x.provider_id = p.user_id AND x.status = 'pending')" : "p.is_staff_shopper"} AS extra
     FROM ${table} p JOIN users u ON u.id = p.user_id ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY p.status = 'pending' DESC, p.submitted_at DESC LIMIT ? OFFSET ?`,
    ...args, pg.limit + 1, pg.offset);
  return { items: items.slice(0, pg.limit), page: pg.page, hasMore: items.length > pg.limit };
}

export async function getApplication(ctx: Ctx, kind: "provider" | "driver", userId: string) {
  requireCap(ctx, "applications");
  const profile = await one<Record<string, unknown> & { status: string; areas: string }>(ctx.db, `SELECT * FROM ${kind === "provider" ? "provider_profiles" : "driver_profiles"} WHERE user_id = ?`, userId);
  if (!profile) throw notFound();
  const [user, documents, removedDocuments, categories, listings, history] = await Promise.all([
    one<{ name: string; email: string; phone: string | null; status: string; created_at: number }>(ctx.db, "SELECT name, email, phone, status, created_at FROM users WHERE id = ?", userId),
    all<{ id: string; kind: string; status: string; expires_at: number | null; note: string | null; created_at: number; upload_key: string; filename: string | null }>(
      ctx.db, "SELECT d.id, d.kind, d.status, d.expires_at, d.note, d.created_at, d.upload_key, up.filename FROM documents d JOIN uploads up ON up.key = d.upload_key WHERE d.user_id = ? AND d.context = ? AND d.removed_at IS NULL ORDER BY d.created_at DESC LIMIT 100", userId, kind),
    // Documents the applicant withdrew: the file is gone, the record and any reviewer's note remain.
    all<{ id: string; kind: string; status: string; note: string | null; created_at: number; removed_at: number }>(
      ctx.db, "SELECT id, kind, status, note, created_at, removed_at FROM documents WHERE user_id = ? AND context = ? AND removed_at IS NOT NULL ORDER BY removed_at DESC LIMIT 50", userId, kind),
    kind === "provider" ? all<{ category_id: string; name: string; status: string; expires_at: number | null; note: string | null; regulated: number; required_checks: string | null }>(
      ctx.db, "SELECT x.category_id, c.name, x.status, x.expires_at, x.note, c.regulated, c.required_checks FROM provider_categories x JOIN categories c ON c.id = x.category_id WHERE x.provider_id = ? ORDER BY c.sort", userId) : [],
    kind === "provider" ? all<{ id: string; title: string; status: string }>(ctx.db, "SELECT id, title, status FROM listings WHERE provider_id = ? ORDER BY updated_at DESC LIMIT 50", userId) : [],
    all<{ action: string; reason: string | null; created_at: number; actor: string | null }>(ctx.db, "SELECT a.action, a.reason, a.created_at, u.name AS actor FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE a.entity_type = ? AND a.entity_id = ? ORDER BY a.created_at DESC LIMIT 50", kind, userId),
  ]);
  const invited = kind === "provider" && (await one<{ password_hash: string }>(ctx.db, "SELECT password_hash FROM users WHERE id = ?", userId))?.password_hash === INVITED;
  return { kind, invited, profile: { ...profile, areas: parseJson<string[]>(profile.areas, []) }, user: user!, documents, removedDocuments, categories, listings, history, now: ctx.now };
}

/**
 * Staff set up a provider who applied outside the website (by phone, at an event). The account starts as a pending
 * application to be vetted like any other, and the provider is emailed a link to choose their own password.
 * An existing account is never taken over: its owner applies from it themselves.
 */
export async function createProvider(ctx: Ctx, input: ProviderApplication & { email: string; name: string; reason: string }) {
  if (await one(ctx.db, "SELECT 1 FROM users WHERE email = ?", input.email)) throw conflict("An account already uses this email. Ask its owner to apply from their account.");
  const id = newId("usr");
  await run(ctx.db, "INSERT INTO users (id, email, password_hash, name, phone, created_at) VALUES (?,?,?,?,?,?)", id, input.email, INVITED, input.name, input.phone, ctx.now);
  try {
    await saveProviderApplication(ctx, id, input);
  } catch (e) {
    // Nothing else refers to the account yet, so a rejected application leaves no half-made user behind.
    await run(ctx.db, "DELETE FROM users WHERE id = ? AND password_hash = ?", id, INVITED);
    throw e;
  }
  const invite = await sendInvitation(ctx, id, input.email, input.name);
  await audit(ctx, "provider.create", "provider", id, input.reason, { invited: invite.sent });
  return { user_id: id, invited: invite.sent, reason: invite.reason ?? null };
}

/** Send a staff-created provider a fresh password link, while they haven't chosen a password yet. */
export async function resendProviderInvite(ctx: Ctx, input: { user_id: string }) {
  const u = await one<{ email: string; name: string; password_hash: string }>(ctx.db, "SELECT u.email, u.name, u.password_hash FROM users u JOIN provider_profiles p ON p.user_id = u.id WHERE u.id = ?", input.user_id);
  if (!u) throw notFound();
  if (u.password_hash !== INVITED) throw conflict("This provider has already set a password. They can use “Forgot password” if they need a new one.");
  const res = await sendInvitation(ctx, input.user_id, u.email, u.name);
  if (!res.sent) throw new AppError(503, `The invitation wasn't sent: ${res.reason ?? "the email provider didn't accept it."}`);
  await audit(ctx, "provider.invite", "provider", input.user_id, null);
  return {};
}

/** File a document a provider sent to SoConvenient directly. It is reviewed like any other. */
export async function staffAddDocument(ctx: Ctx, input: { user_id: string; kind: string; upload_key: string; expires_on: string | null; note: string | null }) {
  if (!(await one(ctx.db, "SELECT 1 FROM provider_profiles WHERE user_id = ?", input.user_id))) throw notFound();
  const id = await storeDocument(ctx, input.user_id, { context: "provider", kind: input.kind, upload_key: input.upload_key, expires_on: input.expires_on });
  await ctx.db.batch([
    auditStmt(ctx, "document.add", "provider", input.user_id, input.note, { document: id, kind: input.kind }),
    notifyStmt(ctx, input.user_id, "Document added to your profile", `SoConvenient added your ${DOCUMENT_KINDS.provider[input.kind]?.toLowerCase() ?? "document"} to your profile.`, "/provider/profile#documents"),
  ]);
  return { id };
}

const REVIEW_STATUS = { approve: "approved", reject: "rejected", suspend: "suspended", reinstate: "approved" } as const;

function expiryFrom(ctx: Ctx, date: string | null): number | null {
  if (!date) return null;
  const ms = Date.parse(`${date}T23:59:59Z`);
  if (Number.isNaN(ms)) throw bad("Enter a valid expiry date.", { expires_on: "Invalid date." });
  if (ms < ctx.now) throw bad("The expiry date has already passed.", { expires_on: "In the past." });
  return ms;
}

export async function reviewProvider(ctx: Ctx, input: { user_id: string; action: keyof typeof REVIEW_STATUS; reason: string }) {
  const p = await one<{ status: string }>(ctx.db, "SELECT status FROM provider_profiles WHERE user_id = ?", input.user_id);
  if (!p) throw notFound();
  const status = REVIEW_STATUS[input.action];
  const allowed = { approve: ["pending", "rejected"], reject: ["pending"], suspend: ["approved"], reinstate: ["suspended"] }[input.action];
  if (!allowed.includes(p.status)) throw conflict(`A ${p.status} application can't be ${input.action === "approve" ? "approved" : input.action + "ed"}.`);
  const titles = { approved: "Your provider application was approved", rejected: "Your provider application wasn't approved", suspended: "Your provider account has been suspended" } as const;
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE provider_profiles SET status = ?, review_reason = ?, reviewed_at = ?, reviewed_by = ?, online = CASE WHEN ? = 'approved' THEN online ELSE 0 END, updated_at = ? WHERE user_id = ?", status, input.reason, ctx.now, ctx.user!.id, status, ctx.now, input.user_id),
    // Suspended or rejected providers must not hold live offers.
    ...(status !== "approved" ? [stmt(ctx.db, "UPDATE booking_offers SET status = 'withdrawn', responded_at = ? WHERE provider_id = ? AND status IN ('pending','queued')", ctx.now, input.user_id)] : []),
    auditStmt(ctx, `provider.${input.action}`, "provider", input.user_id, input.reason),
    notifyStmt(ctx, input.user_id, titles[status], input.reason, "/provider", "application.decision"),
  ]);
  return {};
}

export async function reviewProviderCategory(ctx: Ctx, input: { user_id: string; category_id: string; status: "approved" | "rejected" | "pending"; expires_on: string | null; note: string | null }) {
  const row = await one<{ name: string; regulated: number }>(ctx.db, "SELECT c.name, c.regulated FROM provider_categories x JOIN categories c ON c.id = x.category_id WHERE x.provider_id = ? AND x.category_id = ?", input.user_id, input.category_id);
  if (!row) throw notFound();
  const expires = input.status === "approved" ? expiryFrom(ctx, input.expires_on) : null;
  if (input.status === "approved" && row.regulated === 1 && (!expires || !input.note)) {
    throw bad("Regulated categories need a note of the evidence reviewed and its expiry date.", { expires_on: "Required for regulated categories.", note: "Describe the evidence reviewed." });
  }
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE provider_categories SET status = ?, expires_at = ?, note = ?, reviewed_by = ?, reviewed_at = ? WHERE provider_id = ? AND category_id = ?", input.status, expires, input.note, ctx.user!.id, ctx.now, input.user_id, input.category_id),
    auditStmt(ctx, "provider.category_review", "provider", input.user_id, input.note, { category: input.category_id, status: input.status, expires }),
    notifyStmt(ctx, input.user_id, `${row.name}: ${input.status === "approved" ? "approved" : input.status === "rejected" ? "not approved" : "under review"}`, input.note, "/provider", input.status === "pending" ? null : "application.decision"),
  ]);
  return {};
}

export async function reviewDocument(ctx: Ctx, input: { id: string; status: "accepted" | "rejected"; note: string | null }) {
  const d = await one<{ user_id: string; context: string; kind: string }>(ctx.db, "SELECT user_id, context, kind FROM documents WHERE id = ? AND removed_at IS NULL", input.id);
  if (!d) throw notFound();
  if (input.status === "rejected" && !input.note) throw bad("Say why the document was rejected.", { note: "Required." });
  // Guarded so a document the applicant withdraws at the same moment is never recorded as accepted.
  const changed = await run(ctx.db, "UPDATE documents SET status = ?, note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ? AND removed_at IS NULL", input.status, input.note, ctx.user!.id, ctx.now, input.id);
  if (!changed) throw conflict("The applicant has just removed this document.");
  await ctx.db.batch([
    auditStmt(ctx, "document.review", d.context, d.user_id, input.note, { document: input.id, status: input.status }),
    ...(input.status === "rejected" ? [notifyStmt(ctx, d.user_id, "A document needs replacing", input.note, d.context === "provider" ? "/provider" : "/driver")] : []),
  ]);
  return {};
}

export async function reviewDriver(ctx: Ctx, input: { user_id: string; action: keyof typeof REVIEW_STATUS; reason: string; checks_expire_on: string | null }) {
  const d = await one<{ status: string }>(ctx.db, "SELECT status FROM driver_profiles WHERE user_id = ?", input.user_id);
  if (!d) throw notFound();
  const status = REVIEW_STATUS[input.action];
  const allowed = { approve: ["pending", "rejected"], reject: ["pending"], suspend: ["approved"], reinstate: ["suspended"] }[input.action];
  if (!allowed.includes(d.status)) throw conflict(`A ${d.status} application can't be ${input.action === "approve" ? "approved" : input.action + "ed"}.`);
  const expires = status === "approved" ? expiryFrom(ctx, input.checks_expire_on) : null;
  const titles = { approved: "Your shopper/driver application was approved", rejected: "Your shopper/driver application wasn't approved", suspended: "Your shopper/driver account has been suspended" } as const;
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE driver_profiles SET status = ?, review_reason = ?, reviewed_at = ?, reviewed_by = ?, checks_expire_at = CASE WHEN ? = 'approved' THEN ? ELSE checks_expire_at END, available = CASE WHEN ? = 'approved' THEN available ELSE 0 END, updated_at = ? WHERE user_id = ?",
      status, input.reason, ctx.now, ctx.user!.id, status, expires, status, ctx.now, input.user_id),
    ...(status !== "approved" ? [stmt(ctx.db, "UPDATE order_offers SET status = 'withdrawn', responded_at = ? WHERE driver_id = ? AND status = 'offered'", ctx.now, input.user_id)] : []),
    auditStmt(ctx, `driver.${input.action}`, "driver", input.user_id, input.reason, { checks_expire_at: expires }),
    notifyStmt(ctx, input.user_id, titles[status], input.reason, "/driver", "application.decision"),
  ]);
  return {};
}

/**
 * Hold, or release, every transfer to one provider (e.g. while a complaint is investigated). The reason is stored,
 * shown to the provider and audited. Releasing moves no money by itself: each held booking is settled again and
 * still has to meet every prerequisite.
 */
export async function setProviderPayoutHold(ctx: Ctx, input: { user_id: string; hold: boolean; reason: string }) {
  const p = await one<{ payout_hold_reason: string | null }>(ctx.db, "SELECT payout_hold_reason FROM provider_profiles WHERE user_id = ?", input.user_id);
  if (!p) throw notFound();
  if (input.hold) {
    const changed = await run(ctx.db, "UPDATE provider_profiles SET payout_hold_reason = ?, payout_hold_at = ?, payout_hold_by = ?, updated_at = ? WHERE user_id = ? AND payout_hold_reason IS NULL", input.reason, ctx.now, ctx.user!.id, ctx.now, input.user_id);
    if (!changed) throw conflict("Payouts to this provider are already on hold. Release the hold to change the reason.");
    await ctx.db.batch([
      auditStmt(ctx, "provider.payout_hold", "provider", input.user_id, input.reason),
      notifyStmt(ctx, input.user_id, "Your payouts are on hold", input.reason, "/provider/earnings"),
    ]);
    return {};
  }
  const changed = await run(ctx.db, "UPDATE provider_profiles SET payout_hold_reason = NULL, payout_hold_at = NULL, payout_hold_by = NULL, updated_at = ? WHERE user_id = ? AND payout_hold_reason IS NOT NULL", ctx.now, input.user_id);
  if (!changed) throw conflict("Payouts to this provider are not on hold.");
  await ctx.db.batch([
    auditStmt(ctx, "provider.payout_release", "provider", input.user_id, input.reason, { held_for: p.payout_hold_reason }),
    notifyStmt(ctx, input.user_id, "Your payouts are no longer on hold", input.reason, "/provider/earnings"),
  ]);
  await settleHeldFor(ctx, input.user_id);
  return {};
}

/** Let a staff member (initially the founder) shop and deliver, buying with company funds. Admin-provisioned and audited. */
export async function provisionStaffShopper(ctx: Ctx, input: { user_id: string; phone: string; base_postcode: string; reason: string }) {
  const target = await one<{ name: string; staff: number }>(ctx.db, "SELECT u.name, EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id) AS staff FROM users u WHERE u.id = ? AND u.status = 'active'", input.user_id);
  if (!target) throw notFound();
  if (!target.staff) throw bad("Only staff accounts can be provisioned as staff shoppers. Other people apply through the driver application.");
  await ctx.db.batch([
    stmt(ctx.db,
      `INSERT INTO driver_profiles (user_id, legal_name, phone, base_postcode, status, review_reason, is_staff_shopper, submitted_at, reviewed_at, reviewed_by, updated_at) VALUES (?,?,?,?,'approved',?,1,?,?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET status = 'approved', is_staff_shopper = 1, phone = excluded.phone, base_postcode = excluded.base_postcode, review_reason = excluded.review_reason, reviewed_at = excluded.reviewed_at, reviewed_by = excluded.reviewed_by, updated_at = excluded.updated_at`,
      input.user_id, target.name, input.phone, input.base_postcode, input.reason, ctx.now, ctx.now, ctx.user!.id, ctx.now),
    auditStmt(ctx, "driver.provision_staff", "driver", input.user_id, input.reason),
  ]);
  return {};
}

// Taxonomy ----------------------------------------------------------------------
export interface CategoryInput { id: string | null; parent_id: string | null; name: string; description: string | null; kind: "service" | "retail"; icon: string | null; regulated: boolean; required_checks: string | null; active: boolean; bookings_enabled: boolean }

export async function saveCategory(ctx: Ctx, input: CategoryInput) {
  if (input.parent_id) {
    const parent = await one<{ kind: string; parent_id: string | null }>(ctx.db, "SELECT kind, parent_id FROM categories WHERE id = ?", input.parent_id);
    if (!parent || parent.parent_id || parent.kind !== input.kind || input.parent_id === input.id) throw bad("Choose a top-level category of the same type as the parent.", { parent_id: "Invalid parent." });
  }
  // Regulated categories can only take bookings once the eligibility checks staff must perform are written down.
  if (input.regulated && input.bookings_enabled && !input.required_checks) throw bad("Describe the required eligibility checks before enabling bookings for a regulated category.", { required_checks: "Required for regulated categories." });
  if (input.id) {
    const existing = await one<{ kind: string }>(ctx.db, "SELECT kind FROM categories WHERE id = ?", input.id);
    if (!existing) throw notFound();
    if (existing.kind !== input.kind) throw bad("A category's type can't be changed.");
    if (input.parent_id && (await one(ctx.db, "SELECT 1 FROM categories WHERE parent_id = ?", input.id))) throw bad("A category with subcategories can't become a subcategory.");
    await ctx.db.batch([
      stmt(ctx.db, "UPDATE categories SET parent_id=?, name=?, description=?, icon=?, regulated=?, required_checks=?, active=?, bookings_enabled=? WHERE id=?",
        input.parent_id, input.name, input.description, input.icon, input.regulated ? 1 : 0, input.required_checks, input.active ? 1 : 0, input.bookings_enabled ? 1 : 0, input.id),
      auditStmt(ctx, "category.update", "category", input.id, null, { active: input.active, bookings_enabled: input.bookings_enabled, regulated: input.regulated }),
    ]);
    return { id: input.id };
  }
  let id = slugify(input.name);
  if (await one(ctx.db, "SELECT 1 FROM categories WHERE id = ? OR slug = ?", id, id)) id = `${id}-${newId("c", 4).slice(2)}`;
  await ctx.db.batch([
    stmt(ctx.db, "INSERT INTO categories (id, parent_id, slug, name, description, kind, icon, regulated, required_checks, active, bookings_enabled, sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(sort), 0) + 10 FROM categories WHERE parent_id IS ?))",
      id, input.parent_id, id, input.name, input.description, input.kind, input.icon, input.regulated ? 1 : 0, input.required_checks, input.active ? 1 : 0, input.bookings_enabled ? 1 : 0, input.parent_id),
    auditStmt(ctx, "category.create", "category", id),
  ]);
  return { id };
}

export async function moveCategory(ctx: Ctx, input: { id: string; direction: "up" | "down" }) {
  const cat = await one<{ parent_id: string | null; kind: string }>(ctx.db, "SELECT parent_id, kind FROM categories WHERE id = ?", input.id);
  if (!cat) throw notFound();
  const siblings = await all<{ id: string }>(ctx.db, "SELECT id FROM categories WHERE parent_id IS ? AND kind = ? ORDER BY sort, name", cat.parent_id, cat.kind);
  const i = siblings.findIndex((s) => s.id === input.id);
  const j = input.direction === "up" ? i - 1 : i + 1;
  if (j < 0 || j >= siblings.length) return {};
  [siblings[i], siblings[j]] = [siblings[j], siblings[i]];
  await ctx.db.batch([...siblings.map((s, n) => stmt(ctx.db, "UPDATE categories SET sort = ? WHERE id = ?", n * 10, s.id)), auditStmt(ctx, "category.move", "category", input.id, null, { direction: input.direction })]);
  return {};
}

/**
 * Delete a category that nothing has ever used. One with subcategories, listings, products, bookings or
 * provider approvals is switched off instead, so historical records keep their reference.
 */
export async function deleteCategory(ctx: Ctx, input: { id: string }) {
  const cat = await one<{ name: string; children: number; listings: number; products: number; bookings: number; approvals: number }>(
    ctx.db,
    `SELECT c.name, (SELECT COUNT(*) FROM categories x WHERE x.parent_id = c.id) AS children, (SELECT COUNT(*) FROM listings l WHERE l.category_id = c.id) AS listings,
      (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS products, (SELECT COUNT(*) FROM bookings b WHERE b.category_id = c.id) AS bookings,
      (SELECT COUNT(*) FROM provider_categories pc WHERE pc.category_id = c.id) AS approvals FROM categories c WHERE c.id = ?`,
    input.id);
  if (!cat) throw notFound();
  const used = [cat.children && "subcategories", cat.listings && "listings", cat.products && "products", cat.bookings && "bookings", cat.approvals && "provider applications"].filter(Boolean);
  if (used.length) throw conflict(`"${cat.name}" is used by ${used.join(", ")} and can't be deleted. Switch it off instead to hide it.`);
  try {
    await ctx.db.batch([
      stmt(ctx.db, "DELETE FROM categories WHERE id = ?", input.id),
      auditStmt(ctx, "category.delete", "category", input.id, null, { name: cat.name }),
    ]);
  } catch (e) {
    // Something started using it between the check and the delete: the foreign keys refuse, nothing is lost.
    if (String(e).includes("FOREIGN KEY")) throw conflict(`"${cat.name}" has just been used and can't be deleted. Switch it off instead.`);
    throw e;
  }
  return {};
}

export async function adminCategories(ctx: Ctx) {
  requireCap(ctx, "taxonomy");
  return all<{ id: string; parent_id: string | null; slug: string; name: string; description: string | null; kind: "service" | "retail"; icon: string | null; regulated: number; required_checks: string | null; active: number; bookings_enabled: number; sort: number; listings: number; products: number }>(
    ctx.db,
    `SELECT c.*, (SELECT COUNT(*) FROM listings l WHERE l.category_id = c.id) AS listings, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS products FROM categories c ORDER BY c.kind DESC, c.sort, c.name`);
}

// Listing and review moderation ---------------------------------------------------
export async function staffListListings(ctx: Ctx, input: { q?: string | null; status?: string | null; page?: number | null }) {
  requireCap(ctx, "catalogue");
  const pg = page(input, 25);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (input.status && ["draft", "published", "suspended"].includes(input.status)) {
    where.push("l.status = ?");
    args.push(input.status);
  }
  if (input.q) {
    where.push("(l.title LIKE ? ESCAPE '\\' OR p.display_name LIKE ? ESCAPE '\\')");
    args.push(like(input.q.slice(0, 80)), like(input.q.slice(0, 80)));
  }
  const items = await all<{ id: string; title: string; status: string; pricing_type: string; price_pence: number | null; provider: string; provider_id: string; provider_status: string; category: string; moderation_note: string | null; updated_at: number }>(
    ctx.db,
    `SELECT l.id, l.title, l.status, l.pricing_type, l.price_pence, p.display_name AS provider, p.user_id AS provider_id, p.status AS provider_status, c.name AS category, l.moderation_note, l.updated_at
     FROM listings l JOIN provider_profiles p ON p.user_id = l.provider_id JOIN categories c ON c.id = l.category_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY l.updated_at DESC LIMIT ? OFFSET ?`,
    ...args, pg.limit + 1, pg.offset);
  return { items: items.slice(0, pg.limit), page: pg.page, hasMore: items.length > pg.limit };
}

export async function moderateListing(ctx: Ctx, input: { id: string; action: "suspend" | "restore"; note: string }) {
  const l = await one<{ provider_id: string; title: string; status: string }>(ctx.db, "SELECT provider_id, title, status FROM listings WHERE id = ?", input.id);
  if (!l) throw notFound();
  if (input.action === "suspend" ? l.status === "suspended" : l.status !== "suspended") throw conflict("The listing is already in that state.");
  await ctx.db.batch([
    // Restored listings return as drafts: the provider republishes, which re-runs the eligibility checks.
    stmt(ctx.db, "UPDATE listings SET status = ?, moderation_note = ?, updated_at = ? WHERE id = ?", input.action === "suspend" ? "suspended" : "draft", input.note, ctx.now, input.id),
    ...(input.action === "suspend" ? [stmt(ctx.db, "UPDATE booking_offers SET status = 'withdrawn', responded_at = ? WHERE listing_id = ? AND status IN ('pending','queued')", ctx.now, input.id)] : []),
    auditStmt(ctx, `listing.${input.action}`, "listing", input.id, input.note),
    notifyStmt(ctx, l.provider_id, input.action === "suspend" ? "A listing was suspended" : "A listing was restored", `"${l.title}": ${input.note}`, "/provider/listings"),
  ]);
  return {};
}

export async function staffListReviews(ctx: Ctx, input: { filter?: string | null; page?: number | null }) {
  requireCap(ctx, "reviews");
  const pg = page(input, 25);
  const where = input.filter === "reported" ? "WHERE r.reported_at IS NOT NULL AND r.moderated_by IS NULL" : input.filter === "hidden" ? "WHERE r.status = 'hidden'" : "";
  const items = await all<{ id: string; rating: number; body: string | null; status: string; created_at: number; reported_at: number | null; report_reason: string | null; handled: number; customer: string; provider: string; booking_id: string; ref: string }>(
    ctx.db,
    `SELECT r.id, r.rating, r.body, r.status, r.created_at, r.reported_at, r.report_reason, r.moderated_by IS NOT NULL AS handled, u.name AS customer, p.display_name AS provider, r.booking_id, b.ref
     FROM reviews r JOIN users u ON u.id = r.customer_id JOIN provider_profiles p ON p.user_id = r.provider_id JOIN bookings b ON b.id = r.booking_id ${where} ORDER BY r.reported_at IS NULL, r.created_at DESC LIMIT ? OFFSET ?`,
    pg.limit + 1, pg.offset);
  return { items: items.slice(0, pg.limit), page: pg.page, hasMore: items.length > pg.limit };
}

export async function moderateReview(ctx: Ctx, input: { id: string; action: "hide" | "publish" | "dismiss"; reason: string }) {
  const r = await one(ctx.db, "SELECT 1 FROM reviews WHERE id = ?", input.id);
  if (!r) throw notFound();
  await ctx.db.batch([
    input.action === "dismiss"
      ? stmt(ctx.db, "UPDATE reviews SET moderated_by = ? WHERE id = ?", ctx.user!.id, input.id)
      : stmt(ctx.db, "UPDATE reviews SET status = ?, moderated_by = ? WHERE id = ?", input.action === "hide" ? "hidden" : "published", ctx.user!.id, input.id),
    auditStmt(ctx, `review.${input.action}`, "review", input.id, input.reason),
  ]);
  return {};
}

// Settings and launch gates ---------------------------------------------------------
export async function adminSettings(ctx: Ctx) {
  requireCap(ctx, "settings");
  const rows = await all<{ key: string; value: string | null; updated_at: number | null; updated_by: string | null }>(ctx.db, "SELECT s.key, s.value, s.updated_at, u.name AS updated_by FROM settings s LEFT JOIN users u ON u.id = s.updated_by");
  const raw = new Map(rows.map((r) => [r.key, r]));
  const settings = await getSettings(ctx.db);
  return {
    defs: (Object.entries(SETTING_DEFS) as [SettingKey, SettingDef][]).map(([key, def]) => ({
      key, ...def, value: settings[key], configured: raw.get(key)?.value != null, updated_at: raw.get(key)?.updated_at ?? null, updated_by: raw.get(key)?.updated_by ?? null,
    })),
    stripe: stripeConfigured(ctx.env), email: emailConfigured(ctx.env), env: ctx.env.APP_ENV ?? "development",
    services: servicesReadiness(ctx.env, settings, { ignoreLive: true }),
    grocery: await retailReadiness(ctx, settings, "grocery", { ignoreLive: true }),
    general: await retailReadiness(ctx, settings, "general", { ignoreLive: true }),
  };
}

export async function updateSetting(ctx: Ctx, input: { key: string; value: string | number | boolean | null; reason: string | null; unset?: boolean }) {
  if (!(input.key in SETTING_DEFS)) throw bad("Unknown setting.");
  // Clearing a setting is always explicit: a blank field is a mistake, not an instruction to unset.
  if (!input.unset && (input.value === null || input.value === "")) throw bad("Enter a value.", { value: "Required.", value_gbp: "Required." });
  const key = input.key as SettingKey;
  const def: SettingDef = SETTING_DEFS[key];
  let value: unknown = null;
  if (input.value !== null && input.value !== "") {
    if (def.type === "bool") value = input.value === true || input.value === "true" || input.value === "on";
    else if (def.type === "choice") {
      if (!def.choices!.includes(String(input.value))) throw bad("Choose one of the listed options.");
      value = String(input.value);
    } else {
      const n = Number(input.value);
      if (!Number.isSafeInteger(n) || n < 0 || n > 10_000_000) throw bad("Enter a valid amount.", { value: "Invalid value." });
      const max = def.max ?? 1440;
      if (def.type === "int" && (n < 1 || n > max)) throw bad(`Enter a number of ${def.unit ?? "minutes"} between 1 and ${max}.`, { value: `1–${max}.` });
      value = n;
    }
  }
  const settings = await getSettings(ctx.db);
  // Opening checkout is refused until every prerequisite for that flow is genuinely in place.
  if (key === "services_live" && value === true) {
    const r = servicesReadiness(ctx.env, settings, { ignoreLive: true });
    if (!r.ok) throw bad(`Service bookings can't be opened yet: ${r.blockers.join(" ")}`);
  }
  if (key === "retail_live" && value === true) {
    const r = await retailReadiness(ctx, settings, null, { ignoreLive: true });
    if (!r.ok) throw bad(`Shopping checkout can't be opened yet: ${r.blockers.join(" ")}`);
  }
  // A policy gate can only be confirmed once the approved document is actually published.
  for (const [slug, p] of Object.entries(POLICIES)) {
    if (key === p.gate && value === true && !(await one(ctx.db, "SELECT 1 FROM policies WHERE slug = ? AND published = 1", slug))) throw bad(`Publish the "${p.title}" document before confirming this gate.`);
  }
  if (key === "driver_settlement_enabled" && value === true && settings.driver_fee_pence == null) throw bad("Set the driver fee before enabling settlements.");
  if ((key.startsWith("gate_") || key.endsWith("_live") || def.group === "fees") && !input.reason) throw bad("Give a reason for this change — it is recorded in the audit log.", { reason: "Required." });
  const stmts = [
    stmt(ctx.db, "INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at", key, value === null ? null : JSON.stringify(value), ctx.user!.id, ctx.now),
    auditStmt(ctx, "setting.update", "setting", key, input.reason, { from: settings[key], to: value }),
  ];
  // Withdrawing a launch confirmation closes the flows that depend on it.
  if (key.startsWith("gate_") && value !== true) {
    if (SERVICE_GATES.includes(key)) stmts.push(stmt(ctx.db, "UPDATE settings SET value = 'false', updated_by = ?, updated_at = ? WHERE key = 'services_live'", ctx.user!.id, ctx.now));
    if (RETAIL_GATES.includes(key)) stmts.push(stmt(ctx.db, "UPDATE settings SET value = 'false', updated_by = ?, updated_at = ? WHERE key = 'retail_live'", ctx.user!.id, ctx.now));
  }
  await ctx.db.batch(stmts);
  return {};
}

// Finance -------------------------------------------------------------------------
// Policy documents ---------------------------------------------------------------------
export const POLICIES = {
  terms: { title: "Terms of service", gate: "gate_terms" },
  privacy: { title: "Privacy notice", gate: "gate_privacy" },
  cancellations: { title: "Cancellations and refunds", gate: "gate_consumer" },
} as const;
export type PolicySlug = keyof typeof POLICIES;

/** Published policy documents (public). The text is whatever the founder approved and entered — nothing is generated. */
export async function listPolicies(db: D1Database, includeDrafts = false) {
  const rows = await all<{ slug: PolicySlug; body: string; published: number; updated_at: number }>(db, `SELECT slug, body, published, updated_at FROM policies ${includeDrafts ? "" : "WHERE published = 1"}`);
  return (Object.keys(POLICIES) as PolicySlug[]).map((slug) => {
    const row = rows.find((r) => r.slug === slug);
    return { slug, title: POLICIES[slug].title, body: row?.body ?? null, published: row?.published === 1, updated_at: row?.updated_at ?? null };
  });
}

export async function savePolicy(ctx: Ctx, input: { slug: PolicySlug; body: string; published: boolean }) {
  const settings = await getSettings(ctx.db);
  if (!input.published && settings[POLICIES[input.slug].gate]) throw bad("This document is relied on by a confirmed launch gate. Turn that gate off before unpublishing it.");
  await ctx.db.batch([
    stmt(ctx.db, "INSERT INTO policies (slug, body, published, updated_by, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(slug) DO UPDATE SET body = excluded.body, published = excluded.published, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
      input.slug, input.body, input.published ? 1 : 0, ctx.user!.id, ctx.now),
    auditStmt(ctx, input.published ? "policy.publish" : "policy.save_draft", "policy", input.slug, null, { length: input.body.length }),
  ]);
  return {};
}

export async function listLedger(ctx: Ctx, input: { type?: string | null; q?: string | null; page?: number | null }) {
  requireCap(ctx, "finance");
  const pg = page(input, 40);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (input.type) {
    where.push("l.type = ?");
    args.push(input.type);
  }
  if (input.q) {
    where.push("(COALESCE(b.ref, o.ref) LIKE ? ESCAPE '\\' OR l.stripe_id LIKE ? ESCAPE '\\')");
    args.push(like(input.q.slice(0, 80)), like(input.q.slice(0, 80)));
  }
  const items = await all<{ id: string; type: string; entity_type: string; entity_id: string; amount_pence: number; stripe_id: string | null; note: string | null; created_at: number; ref: string | null }>(
    ctx.db,
    `SELECT l.id, l.type, l.entity_type, l.entity_id, l.amount_pence, l.stripe_id, l.note, l.created_at, COALESCE(b.ref, o.ref) AS ref
     FROM ledger l LEFT JOIN bookings b ON l.entity_type = 'booking' AND b.id = l.entity_id LEFT JOIN orders o ON l.entity_type = 'order' AND o.id = l.entity_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY l.created_at DESC, l.rowid DESC LIMIT ? OFFSET ?`,
    ...args, pg.limit + 1, pg.offset);
  return { items: items.slice(0, pg.limit), page: pg.page, hasMore: items.length > pg.limit };
}

export async function financeExceptions(ctx: Ctx) {
  requireCap(ctx, "finance");
  const [refunds, transfers, alerts, earnings, failedTransfers, mismatches, unrefunded] = await Promise.all([
    all<{ id: string; amount_pence: number; reason: string; error: string | null; created_at: number; entity_type: string; entity_id: string }>(
      ctx.db, "SELECT r.id, r.amount_pence, r.reason, r.error, r.created_at, p.entity_type, p.entity_id FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE r.status = 'failed' ORDER BY r.created_at DESC LIMIT 50"),
    // `error` is what is holding the transfer now: the stored hold reason, or failing that the last Stripe error.
    all<{ id: string; ref: string; provider: string; provider_id: string; error: string | null; hold_reason: string | null; provider_hold: string | null; amount_pence: number | null }>(
      ctx.db,
      `SELECT b.id, b.ref, p.display_name AS provider, p.user_id AS provider_id, COALESCE(b.transfer_hold_reason, t.error) AS error, b.transfer_hold_reason AS hold_reason, p.payout_hold_reason AS provider_hold, t.amount_pence
       FROM bookings b JOIN provider_profiles p ON p.user_id = b.provider_id LEFT JOIN transfers t ON t.booking_id = b.id WHERE b.transfer_status = 'blocked' ORDER BY b.completed_at DESC LIMIT 50`),
    all<{ action: string; entity_type: string | null; entity_id: string | null; reason: string | null; meta: string | null; created_at: number }>(
      ctx.db, "SELECT action, entity_type, entity_id, reason, meta, created_at FROM audit_log WHERE action IN ('payment.mismatch','refund.incomplete','transfer.reversal_failed','payment.dispute_opened','refund.failed','booking.refund_failed','order.refund_failed') ORDER BY created_at DESC LIMIT 50"),
    all<{ id: string; order_id: string; type: string; amount_pence: number; status: string; settlement_ref: string | null; created_at: number; driver: string; ref: string }>(
      ctx.db, "SELECT e.id, e.order_id, e.type, e.amount_pence, e.status, e.settlement_ref, e.created_at, d.legal_name AS driver, o.ref FROM driver_earnings e JOIN driver_profiles d ON d.user_id = e.driver_id JOIN orders o ON o.id = e.order_id ORDER BY e.status, e.created_at DESC LIMIT 200"),
    // Transfers Stripe refused, and attempts that never recorded an outcome (still "pending" after ten minutes).
    all<{ id: string; booking_id: string; ref: string; provider: string; amount_pence: number; status: string; attempts: number; error: string | null; updated_at: number }>(
      ctx.db,
      `SELECT t.id, t.booking_id, b.ref, p.display_name AS provider, t.amount_pence, t.status, t.attempts, t.error, t.updated_at
       FROM transfers t JOIN bookings b ON b.id = t.booking_id JOIN provider_profiles p ON p.user_id = t.provider_id
       WHERE t.status = 'failed' OR (t.status = 'pending' AND t.updated_at < ?) ORDER BY t.updated_at DESC LIMIT 50`,
      ctx.now - 10 * 60_000),
    // Checkout sessions Stripe reported as paid for a different amount or currency than was asked for. The payment is
    // never applied to the booking or order, so money may be sitting at Stripe that the customer is owed back.
    all<{ payment_id: string; kind: string; entity_type: string; entity_id: string; ref: string | null; expected_pence: number; expected_currency: string; received_pence: number | null; received_currency: string | null; payment_status: string; stripe_session_id: string | null; occurrences: number; created_at: number }>(
      ctx.db,
      `SELECT p.id AS payment_id, p.kind, p.entity_type, p.entity_id, COALESCE(b.ref, o.ref) AS ref, p.amount_pence AS expected_pence, p.currency AS expected_currency,
        json_extract(a.meta, '$.received') AS received_pence, json_extract(a.meta, '$.currency') AS received_currency, p.status AS payment_status, p.stripe_session_id,
        COUNT(*) AS occurrences, MAX(a.created_at) AS created_at
       FROM audit_log a JOIN payments p ON p.id = a.entity_id
       LEFT JOIN bookings b ON p.entity_type = 'booking' AND b.id = p.entity_id LEFT JOIN orders o ON p.entity_type = 'order' AND o.id = p.entity_id
       WHERE a.action = 'payment.mismatch' AND a.entity_type = 'payment' GROUP BY p.id ORDER BY MAX(a.created_at) DESC LIMIT 50`),
    // Cancelled bookings and orders still holding the customer's money: the automatic refund failed or was incomplete.
    all<{ entity_type: "booking" | "order"; entity_id: string; ref: string; paid_pence: number; refunded_pence: number; outstanding_pence: number; cancel_reason: string | null; cancelled_at: number | null }>(
      ctx.db,
      `SELECT * FROM (
        SELECT 'booking' AS entity_type, b.id AS entity_id, b.ref, b.paid_pence + b.tip_pence AS paid_pence, b.refunded_pence, b.paid_pence + b.tip_pence - b.refunded_pence AS outstanding_pence, b.cancel_reason,
          (SELECT MAX(e.created_at) FROM events e WHERE e.entity_type = 'booking' AND e.entity_id = b.id AND e.type = 'cancelled') AS cancelled_at
        FROM bookings b WHERE b.status = 'cancelled' AND b.paid_pence + b.tip_pence - b.refunded_pence > 0
        UNION ALL
        SELECT 'order', o.id, o.ref, o.paid_pence, o.refunded_pence, o.paid_pence - o.refunded_pence, o.cancel_reason,
          (SELECT MAX(e.created_at) FROM events e WHERE e.entity_type = 'order' AND e.entity_id = o.id AND e.type = 'cancelled')
        FROM orders o WHERE o.status = 'cancelled' AND o.paid_pence - o.refunded_pence > 0
       ) ORDER BY cancelled_at DESC LIMIT 50`),
  ]);
  const settings = await getSettings(ctx.db);
  return { refunds, transfers, alerts, earnings, failedTransfers, mismatches, unrefundedCancellations: unrefunded, settlementEnabled: settings.driver_settlement_enabled };
}

/** Record that a driver was paid outside the platform (e.g. bank transfer). This moves no money itself. */
export async function recordDriverSettlement(ctx: Ctx, input: { earning_id: string; reference: string }) {
  const settings = await getSettings(ctx.db);
  if (!settings.driver_settlement_enabled) throw bad("Driver settlements are disabled until compensation is configured and enabled.");
  const changed = await run(ctx.db, "UPDATE driver_earnings SET status = 'settled', settlement_ref = ?, settled_by = ?, settled_at = ? WHERE id = ? AND status = 'recorded'", input.reference, ctx.user!.id, ctx.now, input.earning_id);
  if (!changed) throw conflict("This entry is already settled or doesn't exist.");
  await auditStmt(ctx, "driver.settlement_recorded", "driver_earning", input.earning_id, input.reference).run();
  return {};
}

export async function exportLedger(ctx: Ctx): Promise<string> {
  requireCap(ctx, "finance");
  const rows = await all<{ created_at: number; type: string; entity_type: string; ref: string | null; amount_pence: number; stripe_id: string | null; note: string | null }>(
    ctx.db,
    `SELECT l.created_at, l.type, l.entity_type, COALESCE(b.ref, o.ref) AS ref, l.amount_pence, l.stripe_id, l.note
     FROM ledger l LEFT JOIN bookings b ON l.entity_type = 'booking' AND b.id = l.entity_id LEFT JOIN orders o ON l.entity_type = 'order' AND o.id = l.entity_id ORDER BY l.created_at, l.rowid LIMIT 50000`);
  return toCsv([["date_utc", "type", "record", "reference", "amount_gbp", "stripe_id", "note"], ...rows.map((r) => [new Date(r.created_at).toISOString(), r.type, r.entity_type, r.ref, (r.amount_pence / 100).toFixed(2), r.stripe_id, r.note])]);
}

export async function listAudit(ctx: Ctx, input: { q?: string | null; page?: number | null }) {
  requireCap(ctx, "audit");
  const pg = page(input, 50);
  const where = input.q ? "WHERE a.action LIKE ? ESCAPE '\\' OR a.entity_id LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR a.reason LIKE ? ESCAPE '\\'" : "";
  const t = input.q ? like(input.q.slice(0, 80)) : "";
  const items = await all<{ id: string; action: string; entity_type: string | null; entity_id: string | null; reason: string | null; meta: string | null; created_at: number; actor: string | null }>(
    ctx.db,
    `SELECT a.id, a.action, a.entity_type, a.entity_id, a.reason, a.meta, a.created_at, u.name AS actor FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ${where} ORDER BY a.created_at DESC, a.rowid DESC LIMIT ? OFFSET ?`,
    ...(input.q ? [t, t, t, t, pg.limit + 1, pg.offset] : [pg.limit + 1, pg.offset]));
  return { items: items.slice(0, pg.limit), page: pg.page, hasMore: items.length > pg.limit };
}
