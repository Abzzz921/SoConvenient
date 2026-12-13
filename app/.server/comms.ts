// Addresses, messaging, notifications, support cases, custom requests and live location.
import { AppError, alertStaff, all, auditStmt, bad, can, conflict, eventStmt, like, newId, newRef, notFound, notifyStmt, one, page, rateLimit, run, staffWith, stmt, type Ctx, requireCap } from "./core";
import { containsContact } from "~/shared/format";
import { sendEmail } from "./email";
import { lookupPostcode } from "./providers";

// Addresses -------------------------------------------------------------------
export async function saveAddress(ctx: Ctx, input: { id: string | null; label: string | null; line1: string; line2: string | null; city: string; postcode: string; notes: string | null }) {
  const user = ctx.user!;
  const geo = await lookupPostcode(ctx, input.postcode);
  if (input.id) {
    // Past bookings and orders keep their own address snapshot, so editing here never rewrites history.
    const changed = await run(ctx.db, "UPDATE addresses SET label=?, line1=?, line2=?, city=?, postcode=?, outward=?, lat=?, lng=?, notes=? WHERE id=? AND user_id=? AND deleted_at IS NULL",
      input.label, input.line1, input.line2, input.city, geo.postcode, geo.outward, geo.lat, geo.lng, input.notes, input.id, user.id);
    if (!changed) throw notFound();
    return { id: input.id };
  }
  const count = await one<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM addresses WHERE user_id = ? AND deleted_at IS NULL", user.id);
  if ((count?.n ?? 0) >= 20) throw bad("You can save up to 20 addresses. Remove one first.");
  const id = newId("adr");
  await run(ctx.db, "INSERT INTO addresses (id, user_id, label, line1, line2, city, postcode, outward, lat, lng, notes, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    id, user.id, input.label, input.line1, input.line2, input.city, geo.postcode, geo.outward, geo.lat, geo.lng, input.notes, ctx.now);
  return { id };
}
export async function deleteAddress(ctx: Ctx, input: { id: string }) {
  const changed = await run(ctx.db, "UPDATE addresses SET deleted_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL", ctx.now, input.id, ctx.user!.id);
  if (!changed) throw notFound();
  return {};
}
export const listAddresses = (ctx: Ctx) =>
  all<{ id: string; label: string | null; line1: string; line2: string | null; city: string; postcode: string; outward: string; notes: string | null }>(
    ctx.db, "SELECT id, label, line1, line2, city, postcode, outward, notes FROM addresses WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC", ctx.user!.id);

// Threads ---------------------------------------------------------------------
export type ThreadType = "booking" | "order" | "case" | "request";
interface ThreadAccess { role: "customer" | "worker" | "staff"; recipients: string[]; link: (userId: string) => string; label: string; open: boolean; /** Not paid for yet, so contact details stay out of it. */ unpaid?: boolean }

/** Who may read and write a thread. Unrelated users get a 404 so existence is never revealed. */
async function threadAccess(ctx: Ctx, type: ThreadType, id: string): Promise<ThreadAccess> {
  const user = ctx.user!;
  if (type === "booking") {
    const b = await one<{ customer_id: string; provider_id: string | null; ref: string; status: string; paid_pence: number }>(ctx.db, "SELECT customer_id, provider_id, ref, status, paid_pence FROM bookings WHERE id = ?", id);
    if (!b) throw notFound();
    const link = (u: string) => (u === b.customer_id ? `/account/bookings/${id}` : `/provider/jobs/${id}`);
    const base = { link, label: `booking ${b.ref}`, open: Boolean(b.provider_id) && b.status !== "cancelled", unpaid: b.paid_pence === 0 };
    if (b.customer_id === user.id) return { ...base, role: "customer", recipients: b.provider_id ? [b.provider_id] : [] };
    if (b.provider_id === user.id) return { ...base, role: "worker", recipients: [b.customer_id] };
    if (can(user, "bookings.view")) return { ...base, open: true, role: "staff", recipients: [b.customer_id, ...(b.provider_id ? [b.provider_id] : [])] };
  } else if (type === "order") {
    const o = await one<{ customer_id: string; driver_id: string | null; ref: string; status: string }>(ctx.db, "SELECT customer_id, driver_id, ref, status FROM orders WHERE id = ?", id);
    if (!o) throw notFound();
    const link = (u: string) => (u === o.customer_id ? `/account/orders/${id}` : `/driver/orders/${id}`);
    const base = { link, label: `order ${o.ref}`, open: Boolean(o.driver_id) && !["cancelled", "pending_payment"].includes(o.status) };
    if (o.customer_id === user.id) return { ...base, role: "customer", recipients: o.driver_id ? [o.driver_id] : [] };
    if (o.driver_id === user.id) return { ...base, role: "worker", recipients: [o.customer_id] };
    if (can(user, "orders.view")) return { ...base, open: true, role: "staff", recipients: [o.customer_id, ...(o.driver_id ? [o.driver_id] : [])] };
  } else if (type === "case") {
    const c = await one<{ user_id: string | null; ref: string; assigned_to: string | null }>(ctx.db, "SELECT user_id, ref, assigned_to FROM support_cases WHERE id = ?", id);
    if (!c) throw notFound();
    const link = (u: string) => (u === c.user_id ? `/account/support/${id}` : `/admin/support/${id}`);
    if (c.user_id === user.id) return { role: "customer", recipients: c.assigned_to ? [c.assigned_to] : [], link, label: `case ${c.ref}`, open: true };
    if (can(user, "support")) return { role: "staff", recipients: c.user_id ? [c.user_id] : [], link, label: `case ${c.ref}`, open: true };
  } else {
    const r = await one<{ user_id: string; ref: string; decided_by: string | null }>(ctx.db, "SELECT user_id, ref, decided_by FROM custom_requests WHERE id = ?", id);
    if (!r) throw notFound();
    const link = (u: string) => (u === r.user_id ? `/account/requests/${id}` : `/admin/requests/${id}`);
    if (r.user_id === user.id) return { role: "customer", recipients: r.decided_by ? [r.decided_by] : [], link, label: `request ${r.ref}`, open: true };
    if (can(user, "requests")) return { role: "staff", recipients: [r.user_id], link, label: `request ${r.ref}`, open: true };
  }
  throw notFound();
}

export async function getThread(ctx: Ctx, type: ThreadType, id: string) {
  const access = await threadAccess(ctx, type, id);
  const messages = await all<{ id: string; sender_id: string | null; sender: string | null; staff: number; body: string; created_at: number }>(
    ctx.db,
    // The most recent 500, oldest first: a long conversation never hides its latest messages.
    `SELECT * FROM (SELECT m.id, m.sender_id, u.name AS sender, EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = m.sender_id) AS staff, m.body, m.created_at, m.rowid AS seq
     FROM messages m LEFT JOIN users u ON u.id = m.sender_id WHERE m.entity_type = ? AND m.entity_id = ? ORDER BY m.created_at DESC, m.rowid DESC LIMIT 500) ORDER BY created_at, seq`,
    type, id);
  return {
    open: access.open, role: access.role,
    messages: messages.map((m) => ({ id: m.id, mine: m.sender_id === ctx.user!.id, sender: m.staff && access.role !== "staff" ? "SoConvenient support" : type === "booking" && access.role === "customer" && m.sender_id !== ctx.user!.id ? "Your provider" : (m.sender?.split(" ")[0] ?? "Guest"), staff: m.staff === 1, body: m.body, created_at: m.created_at })),
  };
}

export async function sendMessage(ctx: Ctx, input: { type: ThreadType; id: string; body: string }) {
  const user = ctx.user!;
  const access = await threadAccess(ctx, input.type, input.id);
  if (!access.open) throw conflict("Messaging isn't available for this yet.");
  if (access.unpaid && access.role !== "staff" && containsContact(input.body)) throw bad("Please leave out phone numbers, email addresses and links until the booking is paid for. You can arrange everything here.", { body: "Remove contact details." });
  await rateLimit(ctx, `msg:${user.id}`, 60, 600);
  await ctx.db.batch([
    stmt(ctx.db, "INSERT INTO messages (id, entity_type, entity_id, sender_id, body, created_at) VALUES (?,?,?,?,?,?)", newId("msg"), input.type, input.id, user.id, input.body, ctx.now),
    ...access.recipients.filter((r) => r !== user.id).map((r) => notifyStmt(ctx, r, `New message about ${access.label}`, input.body.slice(0, 140), access.link(r), input.type === "case" && access.role === "staff" ? "support.reply" : null)),
    ...(input.type === "case" ? [stmt(ctx.db, "UPDATE support_cases SET updated_at = ?, status = CASE WHEN status = 'resolved' THEN status WHEN ? = 'staff' THEN 'pending' ELSE 'open' END WHERE id = ?", ctx.now, access.role, input.id)] : []),
    ...(input.type === "request" ? [stmt(ctx.db, "UPDATE custom_requests SET updated_at = ? WHERE id = ?", ctx.now, input.id)] : []),
  ]);
  // A customer's reply on a case nobody owns yet goes to everyone who can pick it up; an owned case has already notified its owner.
  if (input.type === "case" && access.role === "customer" && access.recipients.length === 0) {
    await alertStaff(ctx, "support", `Customer replied on ${access.label}`, input.body.slice(0, 140), `/admin/support/${input.id}`);
  }
  // Someone who wrote in without an account has no inbox here, so a staff reply reaches them by email or not at all.
  // The outcome is reported truthfully so staff know whether the reply was delivered.
  if (input.type === "case" && access.role === "staff") {
    const guest = await one<{ ref: string; subject: string; contact_email: string | null }>(ctx.db, "SELECT ref, subject, contact_email FROM support_cases WHERE id = ? AND user_id IS NULL", input.id);
    if (guest) {
      if (!guest.contact_email) return { emailed: false, emailReason: "No contact email was recorded for this case." };
      const res = await sendEmail(ctx, guest.contact_email, `Re: ${guest.subject} [${guest.ref}]`, `${input.body}\n\n— SoConvenient support\nCase reference ${guest.ref}. To reply, contact us at ${ctx.origin}/support and quote this reference.`);
      return { emailed: res.sent, emailReason: res.reason ?? null };
    }
  }
  return {};
}

// Notifications ---------------------------------------------------------------
export async function listNotifications(ctx: Ctx, input: { page?: number | null }) {
  const pg = page(input, 30);
  const items = await all<{ id: string; title: string; body: string | null; link: string | null; read_at: number | null; created_at: number }>(
    ctx.db, "SELECT id, title, body, link, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?", ctx.user!.id, pg.limit + 1, pg.offset);
  return { items: items.slice(0, pg.limit), page: pg.page, hasMore: items.length > pg.limit, now: ctx.now };
}
/** Unread alerts about one area of the account (e.g. the provider portal), newest first, for a dashboard. */
export const unreadNotifications = (ctx: Ctx, linkPrefix: string, limit = 5) =>
  all<{ id: string; title: string; body: string | null; link: string | null; created_at: number }>(
    ctx.db, "SELECT id, title, body, link, created_at FROM notifications WHERE user_id = ? AND read_at IS NULL AND link LIKE ? ORDER BY created_at DESC, rowid DESC LIMIT ?", ctx.user!.id, `${linkPrefix}%`, limit);
export async function unreadCount(ctx: Ctx): Promise<number> {
  if (!ctx.user) return 0;
  return (await one<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL", ctx.user.id))?.n ?? 0;
}
export async function markNotificationsRead(ctx: Ctx, input: { id: string | null }) {
  if (input.id) await run(ctx.db, "UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL", ctx.now, input.id, ctx.user!.id);
  else await run(ctx.db, "UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL", ctx.now, ctx.user!.id);
  return {};
}

// Support ---------------------------------------------------------------------
export async function createCase(ctx: Ctx, input: { subject: string; message: string; entity_type: "booking" | "order" | null; entity_id: string | null; contact_name: string | null; contact_email: string | null }) {
  await rateLimit(ctx, `case:${ctx.user?.id ?? ctx.ip}`, 6, 3600);
  let entityType: string | null = null;
  let entityId: string | null = null;
  if (ctx.user && input.entity_type && input.entity_id) {
    // A case can only be tied to a booking/order the requester is actually party to.
    const owned = input.entity_type === "booking"
      ? await one(ctx.db, "SELECT 1 FROM bookings WHERE id = ? AND (customer_id = ? OR provider_id = ?)", input.entity_id, ctx.user.id, ctx.user.id)
      : await one(ctx.db, "SELECT 1 FROM orders WHERE id = ? AND (customer_id = ? OR driver_id = ?)", input.entity_id, ctx.user.id, ctx.user.id);
    if (!owned) throw notFound();
    entityType = input.entity_type;
    entityId = input.entity_id;
  }
  if (!ctx.user && (!input.contact_name || !input.contact_email)) throw bad("Tell us your name and email so we can reply.", { contact_email: "Required." });
  const id = newId("cas");
  const ref = newRef("SC");
  await ctx.db.batch([
    stmt(ctx.db, "INSERT INTO support_cases (id, ref, user_id, contact_name, contact_email, entity_type, entity_id, subject, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      id, ref, ctx.user?.id ?? null, ctx.user ? null : input.contact_name, ctx.user ? null : input.contact_email, entityType, entityId, input.subject, ctx.now, ctx.now),
    stmt(ctx.db, "INSERT INTO messages (id, entity_type, entity_id, sender_id, body, created_at) VALUES (?,'case',?,?,?,?)", newId("msg"), id, ctx.user?.id ?? null, input.message, ctx.now),
    eventStmt(ctx, "case", id, "opened"),
  ]);
  await alertStaff(ctx, "support", "New support case", `${ref}: ${input.subject}`, `/admin/support/${id}`);
  return { id, ref };
}

export async function listMyCases(ctx: Ctx) {
  return all<{ id: string; ref: string; subject: string; status: string; kind: string; updated_at: number }>(ctx.db, "SELECT id, ref, subject, status, kind, updated_at FROM support_cases WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100", ctx.user!.id);
}

export async function getCase(ctx: Ctx, id: string) {
  const c = await one<{ id: string; ref: string; user_id: string | null; contact_name: string | null; contact_email: string | null; entity_type: string | null; entity_id: string | null; subject: string; kind: string; status: string; assigned_to: string | null; resolution: string | null; created_at: number; updated_at: number; resolved_at: number | null }>(ctx.db, "SELECT * FROM support_cases WHERE id = ?", id);
  if (!c) throw notFound();
  const staff = can(ctx.user, "support");
  if (c.user_id !== ctx.user!.id && !staff) throw notFound();
  const [thread, requester, assignee, entityRef, events, assignable] = await Promise.all([
    getThread(ctx, "case", id),
    c.user_id && staff ? one<{ name: string; email: string }>(ctx.db, "SELECT name, email FROM users WHERE id = ?", c.user_id) : null,
    c.assigned_to ? one<{ name: string }>(ctx.db, "SELECT name FROM users WHERE id = ?", c.assigned_to) : null,
    c.entity_id ? one<{ ref: string }>(ctx.db, `SELECT ref FROM ${c.entity_type === "booking" ? "bookings" : "orders"} WHERE id = ?`, c.entity_id) : null,
    staff ? all<{ type: string; note: string | null; created_at: number; actor: string | null }>(ctx.db, "SELECT e.type, e.note, e.created_at, u.name AS actor FROM events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.entity_type = 'case' AND e.entity_id = ? ORDER BY e.created_at", id) : [],
    // Who the case can be handed to: active staff able to work support cases.
    staff ? staffWith(ctx, "support", 100) : [],
  ]);
  return {
    case: { ...c, contact_name: staff ? c.contact_name : null, contact_email: staff ? c.contact_email : null, assigned_to: staff ? c.assigned_to : null },
    thread, requester, assignee: assignee?.name ?? null, entityRef: entityRef?.ref ?? null, events, staff, assignable,
  };
}

export async function staffUpdateCase(ctx: Ctx, input: { id: string; action: "assign_me" | "unassign" | "assign_to" | "resolve" | "reopen"; resolution: string | null; assign_to?: string | null }) {
  const c = await one<{ user_id: string | null; ref: string; status: string }>(ctx.db, "SELECT user_id, ref, status FROM support_cases WHERE id = ?", input.id);
  if (!c) throw notFound();
  const me = ctx.user!.id;
  if (input.action === "resolve") {
    if (!input.resolution) throw bad("Describe how the case was resolved.", { resolution: "Required." });
    await ctx.db.batch([
      stmt(ctx.db, "UPDATE support_cases SET status = 'resolved', resolution = ?, resolved_at = ?, updated_at = ?, assigned_to = COALESCE(assigned_to, ?) WHERE id = ?", input.resolution, ctx.now, ctx.now, me, input.id),
      eventStmt(ctx, "case", input.id, "resolved", input.resolution),
      auditStmt(ctx, "case.resolve", "case", input.id, input.resolution),
      ...(c.user_id ? [notifyStmt(ctx, c.user_id, "Support case resolved", `Case ${c.ref}: ${input.resolution.slice(0, 140)}`, `/account/support/${input.id}`, "support.reply")] : []),
    ]);
  } else if (input.action === "reopen") {
    await ctx.db.batch([stmt(ctx.db, "UPDATE support_cases SET status = 'open', resolved_at = NULL, updated_at = ? WHERE id = ?", ctx.now, input.id), eventStmt(ctx, "case", input.id, "reopened")]);
  } else if (input.action === "assign_to") {
    // Hand the case to a colleague: they must be active staff who can work support cases.
    const to = input.assign_to ? (await staffWith(ctx, "support", 500)).find((s) => s.id === input.assign_to) : null;
    if (!to) throw bad("Choose an active member of staff who handles support.", { assign_to: "Choose a colleague." });
    await ctx.db.batch([
      stmt(ctx.db, "UPDATE support_cases SET assigned_to = ?, updated_at = ? WHERE id = ?", to.id, ctx.now, input.id),
      eventStmt(ctx, "case", input.id, "assigned", `To ${to.name}`),
      auditStmt(ctx, "case.assign", "case", input.id, null, { assigned_to: to.id }),
      ...(to.id !== me ? [notifyStmt(ctx, to.id, "A support case was assigned to you", `Case ${c.ref}`, `/admin/support/${input.id}`, "staff.alert")] : []),
    ]);
  } else {
    await ctx.db.batch([
      stmt(ctx.db, "UPDATE support_cases SET assigned_to = ?, updated_at = ? WHERE id = ?", input.action === "assign_me" ? me : null, ctx.now, input.id),
      eventStmt(ctx, "case", input.id, input.action === "assign_me" ? "assigned" : "unassigned"),
    ]);
  }
  return {};
}

export async function staffListCases(ctx: Ctx, input: { status?: string | null; q?: string | null; page?: number | null }) {
  requireCap(ctx, "support");
  const pg = page(input, 25);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (input.status && ["open", "pending", "resolved"].includes(input.status)) {
    where.push("c.status = ?");
    args.push(input.status);
  } else if (input.status === "mine") {
    where.push("c.assigned_to = ? AND c.status != 'resolved'");
    args.push(ctx.user!.id);
  }
  if (input.q) {
    where.push("(c.ref LIKE ? ESCAPE '\\' OR c.subject LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR c.contact_email LIKE ? ESCAPE '\\')");
    const t = like(input.q.slice(0, 80));
    args.push(t, t, t, t);
  }
  const items = await all<{ id: string; ref: string; subject: string; status: string; kind: string; updated_at: number; requester: string | null; assignee: string | null }>(
    ctx.db,
    `SELECT c.id, c.ref, c.subject, c.status, c.kind, c.updated_at, COALESCE(u.name, c.contact_name) AS requester, a.name AS assignee
     FROM support_cases c LEFT JOIN users u ON u.id = c.user_id LEFT JOIN users a ON a.id = c.assigned_to
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY c.status = 'resolved', c.updated_at DESC LIMIT ? OFFSET ?`,
    ...args, pg.limit + 1, pg.offset);
  return { items: items.slice(0, pg.limit), page: pg.page, hasMore: items.length > pg.limit };
}

// Custom requests ---------------------------------------------------------------
export async function createRequest(ctx: Ctx, input: { kind: "service" | "product" | "other"; title: string; description: string; postcode: string | null; attachment_keys: string[] }) {
  const user = ctx.user!;
  await rateLimit(ctx, `request:${user.id}`, 8, 3600);
  const postcode = input.postcode ? (await lookupPostcode(ctx, input.postcode)).postcode : null;
  const id = newId("req");
  const ref = newRef("SR");
  await ctx.db.batch([
    stmt(ctx.db, "INSERT INTO custom_requests (id, ref, user_id, kind, title, description, postcode, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)", id, ref, user.id, input.kind, input.title, input.description, postcode, ctx.now, ctx.now),
    ...input.attachment_keys.slice(0, 5).map((key) => stmt(ctx.db, "UPDATE uploads SET entity_type = 'request', entity_id = ? WHERE key = ? AND user_id = ? AND purpose = 'request' AND entity_id IS NULL", id, key, user.id)),
    eventStmt(ctx, "request", id, "submitted"),
  ]);
  await alertStaff(ctx, "requests", "New custom request", `${ref}: ${input.title}`, `/admin/requests/${id}`);
  return { id, ref };
}

export async function listMyRequests(ctx: Ctx) {
  return all<{ id: string; ref: string; title: string; kind: string; status: string; updated_at: number }>(ctx.db, "SELECT id, ref, title, kind, status, updated_at FROM custom_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 100", ctx.user!.id);
}

export async function getRequest(ctx: Ctx, id: string) {
  const r = await one<{ id: string; ref: string; user_id: string; kind: string; title: string; description: string; postcode: string | null; status: string; decision_note: string | null; created_at: number; updated_at: number }>(ctx.db, "SELECT * FROM custom_requests WHERE id = ?", id);
  if (!r) throw notFound();
  const staff = can(ctx.user, "requests");
  if (r.user_id !== ctx.user!.id && !staff) throw notFound();
  const [thread, attachments, requester] = await Promise.all([
    getThread(ctx, "request", id),
    all<{ key: string; filename: string | null; content_type: string }>(ctx.db, "SELECT key, filename, content_type FROM uploads WHERE entity_type = 'request' AND entity_id = ?", id),
    staff ? one<{ name: string; email: string; phone: string | null }>(ctx.db, "SELECT name, email, phone FROM users WHERE id = ?", r.user_id) : null,
  ]);
  return { request: r, thread, attachments, requester, staff };
}

/** A decision is a reply to the customer — it never creates a booking, order or payment by itself. */
export async function staffDecideRequest(ctx: Ctx, input: { id: string; status: "info_requested" | "approved" | "declined"; note: string }) {
  const r = await one<{ user_id: string; ref: string }>(ctx.db, "SELECT user_id, ref FROM custom_requests WHERE id = ?", input.id);
  if (!r) throw notFound();
  const titles = { info_requested: "We need a little more information", approved: "Your request was approved for follow-up", declined: "We can't help with this request" } as const;
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE custom_requests SET status = ?, decision_note = ?, decided_by = ?, updated_at = ? WHERE id = ?", input.status, input.note, ctx.user!.id, ctx.now, input.id),
    stmt(ctx.db, "INSERT INTO messages (id, entity_type, entity_id, sender_id, body, created_at) VALUES (?,'request',?,?,?,?)", newId("msg"), input.id, ctx.user!.id, input.note, ctx.now),
    eventStmt(ctx, "request", input.id, input.status, input.note),
    auditStmt(ctx, "request.decide", "request", input.id, input.note, { status: input.status }),
    notifyStmt(ctx, r.user_id, titles[input.status], `Request ${r.ref}: ${input.note.slice(0, 140)}`, `/account/requests/${input.id}`),
  ]);
  return {};
}

export async function staffListRequests(ctx: Ctx, input: { status?: string | null; page?: number | null }) {
  requireCap(ctx, "requests");
  const pg = page(input, 25);
  const filter = input.status && ["new", "info_requested", "approved", "declined"].includes(input.status) ? input.status : null;
  const items = await all<{ id: string; ref: string; title: string; kind: string; status: string; postcode: string | null; created_at: number; requester: string }>(
    ctx.db,
    `SELECT r.id, r.ref, r.title, r.kind, r.status, r.postcode, r.created_at, u.name AS requester FROM custom_requests r JOIN users u ON u.id = r.user_id
     ${filter ? "WHERE r.status = ?" : ""} ORDER BY r.status = 'new' DESC, r.created_at DESC LIMIT ? OFFSET ?`,
    ...(filter ? [filter, pg.limit + 1, pg.offset] : [pg.limit + 1, pg.offset]));
  return { items: items.slice(0, pg.limit), page: pg.page, hasMore: items.length > pg.limit };
}

// Live location -----------------------------------------------------------------
/** Only the assigned worker may publish a position, and only while the job is actually under way. */
async function locationJob(ctx: Ctx, type: "booking" | "order", id: string) {
  const user = ctx.user!;
  if (type === "booking") {
    const b = await one<{ provider_id: string | null; status: string }>(ctx.db, "SELECT provider_id, status FROM bookings WHERE id = ?", id);
    if (!b || b.provider_id !== user.id) throw notFound();
    return { active: b.status === "en_route" };
  }
  const o = await one<{ driver_id: string | null; status: string }>(ctx.db, "SELECT driver_id, status FROM orders WHERE id = ?", id);
  if (!o || o.driver_id !== user.id) throw notFound();
  return { active: ["shopping", "awaiting_substitution", "purchased", "en_route"].includes(o.status) };
}

export async function updateLocation(ctx: Ctx, input: { type: "booking" | "order"; id: string; lat: number; lng: number; accuracy: number | null }) {
  const job = await locationJob(ctx, input.type, input.id);
  if (!job.active) throw new AppError(409, "Location sharing has ended for this job.");
  if (Math.abs(input.lat) > 90 || Math.abs(input.lng) > 180) throw bad("Invalid coordinates.");
  await run(
    ctx.db,
    "INSERT INTO locations (entity_type, entity_id, user_id, lat, lng, accuracy, recorded_at, sharing) VALUES (?,?,?,?,?,?,?,1) ON CONFLICT(entity_type, entity_id) DO UPDATE SET user_id = excluded.user_id, lat = excluded.lat, lng = excluded.lng, accuracy = excluded.accuracy, recorded_at = excluded.recorded_at, sharing = 1",
    input.type, input.id, ctx.user!.id, input.lat, input.lng, input.accuracy, ctx.now);
  return {};
}

export async function stopLocation(ctx: Ctx, input: { type: "booking" | "order"; id: string }) {
  await locationJob(ctx, input.type, input.id);
  await run(ctx.db, "DELETE FROM locations WHERE entity_type = ? AND entity_id = ? AND user_id = ?", input.type, input.id, ctx.user!.id);
  return {};
}

/** Latest shared position, visible only to the job's customer, its assigned worker and authorised staff. */
export async function getLocation(ctx: Ctx, type: "booking" | "order", id: string) {
  const user = ctx.user!;
  const row = type === "booking"
    ? await one<{ a: string; b: string | null }>(ctx.db, "SELECT customer_id AS a, provider_id AS b FROM bookings WHERE id = ?", id)
    : await one<{ a: string; b: string | null }>(ctx.db, "SELECT customer_id AS a, driver_id AS b FROM orders WHERE id = ?", id);
  if (!row) throw notFound();
  if (row.a !== user.id && row.b !== user.id && !can(user, type === "booking" ? "bookings.view" : "orders.view")) throw notFound();
  const loc = await one<{ lat: number; lng: number; accuracy: number | null; recorded_at: number }>(ctx.db, "SELECT lat, lng, accuracy, recorded_at FROM locations WHERE entity_type = ? AND entity_id = ? AND sharing = 1", type, id);
  return { location: loc, now: ctx.now };
}

