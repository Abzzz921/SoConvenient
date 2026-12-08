import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { adminSettings } from "../app/.server/admin";
import { handleApi, runScheduled } from "../app/.server/api";
import { expireStaleBookings } from "../app/.server/bookings";
import { getCase } from "../app/.server/comms";
import { driverWorkspace, eligibleDrivers } from "../app/.server/orders";
import { HOLD_UNPAID } from "../app/.server/payments";
import { canStartOn, getPublicProvider, listOwnListings, searchListings } from "../app/.server/providers";
import { londonToMs, weekdayOfDate } from "../app/shared/format";
import { stripeDouble } from "./stripe-double";
import { type Client, ORIGIN, addAddress, anon, completeCheckout, inDays, openServices, provider, row, rows, setSetting, signUp, staff, tomorrow, uniq, zone } from "./helpers";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const PDF = new TextEncoder().encode("%PDF-1.4\n%test\n");

async function upload(c: Client, purpose: string, bytes: Uint8Array, name = "photo.png", type = "image/png"): Promise<string> {
  const form = new FormData();
  form.set("purpose", purpose);
  form.set("file", new File([bytes as Uint8Array<ArrayBuffer>], name, { type }));
  const res = (await handleApi(new Request(`${ORIGIN}/api/upload`, { method: "POST", headers: { Origin: ORIGIN, Cookie: c.cookie, "CF-Connecting-IP": c.ip }, body: form }), env))!;
  if (res.status !== 200) throw new Error(`upload failed: ${res.status}`);
  return ((await res.json()) as { data: { key: string } }).data.key;
}
const stored = async (key: string) => ({ row: Boolean(await row("SELECT 1 AS x FROM uploads WHERE key = ?", key)), file: (await env.BUCKET!.head(key)) !== null });
async function document(c: Client, context: "provider" | "driver", kind: string, expires_on = "") {
  const key = await upload(c, "document", PDF, "evidence.pdf", "application/pdf");
  const { id } = await c.must<{ id: string }>("document.add", { context, kind, upload_key: key, expires_on });
  return { id, key };
}
const lapse = (documentId: string) => row("UPDATE documents SET expires_at = ? WHERE id = ? RETURNING id", Date.now() - 1000, documentId); // time passes
const alerts = (userId: string, link: string) => rows<{ title: string; body: string | null; read_at: number | null }>("SELECT title, body, read_at FROM notifications WHERE user_id = ? AND link = ? AND kind = 'staff.alert' ORDER BY created_at, rowid", userId, link);
const transfersTo = (acct: string) => [...stripeDouble.transfers.values()].filter((t) => t.destination === acct);
const scheduled = { timing: "scheduled", urgent: false, date: tomorrow(), time: "10:00", description: "Test job", consent: true };
const pendingOffer = async (bookingId: string) => (await row("SELECT id FROM booking_offers WHERE booking_id = ? AND status = 'pending'", bookingId))!.id as string;
const booking = (id: string) => row<Record<string, any>>("SELECT * FROM bookings WHERE id = ?", id).then((b) => b!);

// Email goes to an in-memory stand-in for the provider's API; nothing leaves the test.
const mail: { to: string[]; subject: string; text: string }[] = [];
let mailStatus = 200;
const mailEnv = { ...env, RESEND_API_KEY: "re_isolated_double", EMAIL_FROM: "SoConvenient <alerts@example.test>" } as typeof env;
/** Call an action with email configured, then let the after-response work (the email hand-off) finish. */
async function callWithEmail(c: Client, action: string, body: unknown = {}, withEnv = mailEnv) {
  const after: Promise<unknown>[] = [];
  const res = (await handleApi(new Request(`${ORIGIN}/api/${action}`, { method: "POST", headers: c.headers(), body: JSON.stringify(body) }), withEnv, { waitUntil: (p) => void after.push(p) }))!;
  await Promise.all(after);
  return (await res.json()) as { ok: boolean; data: any };
}
const verify = (c: Client) => row("UPDATE users SET email_verified_at = ? WHERE id = ? RETURNING id", Date.now(), c.userId);

let admin: Client;
let agent: Client;
let colleague: Client;
let ops: Client;
beforeAll(async () => {
  admin = await staff("admin");
  agent = await staff("support");
  colleague = await staff("support");
  ops = await staff("operations");
  await openServices(admin);
  const passthrough = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url);
    if (url.hostname !== "api.resend.com") return passthrough(input, init);
    mail.push(JSON.parse(String(init?.body)));
    return Promise.resolve(new Response("{}", { status: mailStatus }));
  });
});

/** A completed £50 booking, paid in full, that the customer has not yet confirmed. */
async function finished() {
  const z = zone();
  const p = await provider(admin, { areas: z.outward, price: "50" });
  const customer = await signUp();
  const { id } = await customer.must("booking.create", { mode: "manual", listing_id: p.listingId, address_id: await addAddress(customer, z.postcode), ...scheduled });
  await p.client.must("booking.offer", { offer_id: await pendingOffer(id), accept: true });
  await completeCheckout((await customer.must("booking.pay", { booking_id: id })).url);
  for (const to of ["en_route", "in_progress", "completed"]) await p.client.must("booking.progress", { booking_id: id, to });
  const acct = (await row("SELECT stripe_account_id AS a FROM provider_profiles WHERE user_id = ?", p.client.userId))!.a as string;
  return { z, p, customer, id, acct };
}

describe("searching services by price and date", () => {
  it("a price limit keeps fixed and hourly listings at or under it and leaves out quote-only ones", async () => {
    const z = zone();
    const cheap = await provider(admin, { areas: z.outward, price: "40", stripe: false });
    const hourly = await provider(admin, { areas: z.outward, pricing: "hourly", price: "45", stripe: false });
    const dear = await provider(admin, { areas: z.outward, price: "60", stripe: false });
    const quote = await provider(admin, { areas: z.outward, pricing: "quote", stripe: false });
    const ctx = await anon().ctx();
    const all = await searchListings(ctx, { category: "cleaning", postcode: z.postcode });
    expect(all.items.map((l) => l.id).sort()).toEqual([cheap.listingId, hourly.listingId, dear.listingId, quote.listingId].sort());
    const capped = await searchListings(ctx, { category: "cleaning", postcode: z.postcode, maxPricePence: 4500 });
    expect(capped.items.map((l) => l.id).sort()).toEqual([cheap.listingId, hourly.listingId].sort());
    expect(capped.total).toBe(2);
    expect(Object.keys(capped.items[0])).not.toContain("hours"); // working hours are used to filter, not published
    expect((await searchListings(ctx, { category: "cleaning", postcode: z.postcode, maxPricePence: 3999 })).items).toEqual([]);
  });

  it("'available on' follows the provider's real working hours, time off and bookings", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, stripe: false }); // a 60-minute job
    const day = inDays(5);
    await p.client.must("provider.availability", { hours: [{ weekday: weekdayOfDate(day), start: "09:00", end: "17:00" }] });
    const ctx = await anon().ctx();
    const on = async (date: string) => (await searchListings(ctx, { category: "cleaning", postcode: z.postcode, availableOn: date })).items.map((l) => l.id);
    expect(await on(day)).toEqual([p.listingId]);
    expect(await on(inDays(6))).toEqual([]); // not a working day
    expect(await on(inDays(-1))).toEqual([]); // the past can't be booked
    expect(await on("not-a-date")).toEqual([p.listingId]); // an unreadable date is not applied as a filter

    // Time off that leaves less than the job's length free rules the day out; a little less time off rules it back in.
    await p.client.must("provider.block.add", { start_at: londonToMs(day, 9 * 60)!, end_at: londonToMs(day, 16 * 60 + 30)!, note: "Training" });
    expect(await on(day)).toEqual([]);
    await p.client.must("provider.block.remove", { id: (await row("SELECT id FROM provider_blocks WHERE provider_id = ?", p.client.userId))!.id });
    await p.client.must("provider.block.add", { start_at: londonToMs(day, 9 * 60)!, end_at: londonToMs(day, 16 * 60)!, note: "Training" });
    expect(await on(day)).toEqual([p.listingId]);

    // A booking in the only free hour takes the day away again.
    const customer = await signUp();
    const { id } = await customer.must("booking.create", { mode: "manual", listing_id: p.listingId, address_id: await addAddress(customer, z.postcode), ...scheduled, date: day, time: "16:00" });
    await p.client.must("booking.offer", { offer_id: await pendingOffer(id), accept: true });
    expect(await on(day)).toEqual([]);
  });

  it("the day test needs the whole job to fit after the earliest bookable time", () => {
    const day = inDays(5);
    const hours = `${weekdayOfDate(day)}:540:1020`;
    const now = Date.now();
    expect(canStartOn(hours, [], day, 60, now)).toBe(true);
    expect(canStartOn(hours, [], day, 9 * 60, now)).toBe(false); // longer than the working day
    expect(canStartOn(null, [], day, 60, now)).toBe(false); // no working hours set
    expect(canStartOn(hours, [{ start_at: londonToMs(day, 540)!, end_at: londonToMs(day, 1000)! }], day, 60, now)).toBe(false);
    expect(canStartOn(hours, [{ start_at: londonToMs(day, 600)!, end_at: londonToMs(day, 900)! }], day, 60, now)).toBe(true);
    expect(canStartOn(hours, [], day, 60, londonToMs(day, 10 * 60)!)).toBe(true); // same day, later that morning
    expect(canStartOn(hours, [], day, 60, londonToMs(day, 15 * 60 + 45)!)).toBe(false); // 30 minutes' notice leaves under an hour
  });
});

describe("transaction alerts by email", () => {
  async function caseWithAgent() {
    const customer = await signUp("Erin Emailer");
    const c = await customer.must<{ id: string; ref: string }>("support.create", { subject: "Where is my refund?", message: "It hasn't arrived." });
    await agent.must("support.update", { id: c.id, action: "assign_me" });
    return { customer, c };
  }
  const state = async (userId: string, link: string) => (await row<{ kind: string | null; email_state: string | null; emailed_at: number | null }>("SELECT kind, email_state, emailed_at FROM notifications WHERE user_id = ? AND link = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", userId, link))!;

  it("a support reply is emailed to a confirmed address once the reply is saved, with a link to the case", async () => {
    const { customer, c } = await caseWithAgent();
    await verify(customer);
    mail.length = 0;
    expect((await callWithEmail(agent, "message.send", { type: "case", id: c.id, body: "It was issued this morning." })).ok).toBe(true);
    expect(mail).toHaveLength(1);
    expect(mail[0].to).toEqual([customer.email]);
    expect(mail[0].subject).toBe(`New message about case ${c.ref}`);
    expect(mail[0].text).toContain("It was issued this morning.");
    expect(mail[0].text).toContain(`${ORIGIN}/account/support/${c.id}`);
    const n = await state(customer.userId, `/account/support/${c.id}`);
    expect(n).toMatchObject({ kind: "support.reply", email_state: "sent" });
    expect(n.emailed_at).toBeGreaterThan(0);
    await runScheduled(mailEnv); // nothing is sent twice
    expect(mail).toHaveLength(1);

    // The customer's own reply reaches the agent in the app only: it isn't a transaction alert.
    await callWithEmail(customer, "message.send", { type: "case", id: c.id, body: "Thank you." });
    expect(mail).toHaveLength(1);
    expect((await state(agent.userId, `/admin/support/${c.id}`)).email_state).toBeNull();
  });

  it("sends nothing and records nothing as sent when email isn't configured, the address is unconfirmed or the provider fails", async () => {
    const unconfigured = await caseWithAgent();
    await verify(unconfigured.customer);
    mail.length = 0;
    await callWithEmail(agent, "message.send", { type: "case", id: unconfigured.c.id, body: "Reply without email set up." }, env);
    expect(mail).toHaveLength(0);
    expect(await state(unconfigured.customer.userId, `/account/support/${unconfigured.c.id}`)).toMatchObject({ kind: "support.reply", email_state: null, emailed_at: null });
    await runScheduled(mailEnv); // configuring email later doesn't send what was never queued
    expect(mail).toHaveLength(0);

    const unconfirmed = await caseWithAgent();
    await callWithEmail(agent, "message.send", { type: "case", id: unconfirmed.c.id, body: "Reply to an unconfirmed address." });
    expect(mail).toHaveLength(0);
    expect(await state(unconfirmed.customer.userId, `/account/support/${unconfirmed.c.id}`)).toMatchObject({ email_state: "skipped", emailed_at: null });

    const failing = await caseWithAgent();
    await verify(failing.customer);
    mailStatus = 500;
    const res = await callWithEmail(agent, "message.send", { type: "case", id: failing.c.id, body: "Reply while the email provider is down." });
    mailStatus = 200;
    expect(res.ok).toBe(true); // the reply itself is saved
    expect((await row("SELECT COUNT(*) AS n FROM messages WHERE entity_type = 'case' AND entity_id = ?", failing.c.id))!.n).toBe(2);
    expect(await state(failing.customer.userId, `/account/support/${failing.c.id}`)).toMatchObject({ email_state: "failed", emailed_at: null });
  });

  it("booking, payment and application alerts are queued for email; chatter is not", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward });
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    const { id } = await customer.must("booking.create", { mode: "manual", listing_id: p.listingId, address_id: addressId, ...scheduled });
    const offerId = await pendingOffer(id);
    await callWithEmail(p.client, "booking.offer", { offer_id: offerId, accept: true });
    expect(await state(customer.userId, `/account/bookings/${id}`)).toMatchObject({ kind: "booking.accepted", email_state: "skipped" }); // queued, then not sent: address unconfirmed
    await callWithEmail(admin, "admin.provider.review", { user_id: p.client.userId, action: "suspend", reason: "Complaint under review" });
    expect((await state(p.client.userId, "/provider")).kind).toBe("application.decision");
    expect((await row("SELECT kind, email_state FROM notifications WHERE user_id = ? AND title = 'New job offer'", p.client.userId))).toEqual({ kind: null, email_state: null });
  });
});

describe("staff alerts for new work", () => {
  it("a new support case alerts the people who can work it, once, until they have looked", async () => {
    const customer = await signUp("Cara Customer");
    const c = await customer.must<{ id: string; ref: string }>("support.create", { subject: "Wrong item delivered", message: "I got oat milk instead of whole." });
    const link = `/admin/support/${c.id}`;
    for (const who of [admin, agent, colleague]) expect((await alerts(who.userId, link)).map((a) => a.title)).toEqual(["New support case"]);
    expect(await alerts(ops.userId, link)).toEqual([]); // operations staff can't work support cases
    expect(await alerts(customer.userId, link)).toEqual([]);

    await customer.must("message.send", { type: "case", id: c.id, body: "Any update?" });
    expect(await alerts(agent.userId, link)).toHaveLength(1); // still unread: not repeated
    await agent.must("notifications.read", {});
    await customer.must("message.send", { type: "case", id: c.id, body: "Hello?" });
    expect((await alerts(agent.userId, link)).map((a) => a.title)).toEqual(["New support case", `Customer replied on case ${c.ref}`]);

    // Once someone owns the case, replies go to them alone.
    await colleague.must("support.update", { id: c.id, action: "assign_me" });
    await agent.must("notifications.read", {});
    await customer.must("message.send", { type: "case", id: c.id, body: "Thanks for picking this up." });
    expect(await alerts(agent.userId, link)).toHaveLength(2);
    expect((await row("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND link = ? AND kind IS NULL", colleague.userId, link))!.n).toBe(1);
  });

  it("applications, documents, custom requests and disputes each reach the staff who can act", async () => {
    const applicant = await signUp("Nia Newcomer");
    await applicant.must("provider.apply", { type: "individual", display_name: "Nia's Cleaning", legal_name: "Nia Newcomer", phone: "07700 900222", base_postcode: "RM9 5XX", uk_wide: true, category_ids: ["cleaning"] });
    const application = `/admin/applications/provider/${applicant.userId}`;
    expect(await alerts(ops.userId, application)).toMatchObject([{ title: "New provider application", body: "Nia's Cleaning" }]);
    expect(await alerts(agent.userId, application)).toEqual([]); // support staff don't vet applications
    await ops.must("notifications.read", {});
    await document(applicant, "provider", "insurance");
    expect((await alerts(ops.userId, application)).map((a) => a.title)).toEqual(["New provider application", "Document submitted for review"]);

    const driver = await signUp("Dee Driver");
    await driver.must("driver.apply", { legal_name: "Dee Driver", phone: "07700 900777", base_postcode: "RM9 5XX", vehicle: "Car" });
    expect((await alerts(ops.userId, `/admin/applications/driver/${driver.userId}`)).map((a) => a.title)).toEqual(["New shopper/driver application"]);

    const req = await applicant.must<{ id: string; ref: string }>("request.create", { kind: "service", title: "Piano tuner", description: "Upright piano, before a recital." });
    for (const who of [ops, agent]) expect(await alerts(who.userId, `/admin/requests/${req.id}`)).toMatchObject([{ title: "New custom request", body: `${req.ref}: Piano tuner` }]);

    const b = await finished();
    await b.customer.must("booking.dispute", { booking_id: b.id, reason: "Half the work was not done." });
    expect((await alerts(ops.userId, `/admin/bookings/${b.id}`)).map((a) => a.title)).toEqual(["Problem reported on a booking"]);
    expect(await alerts(agent.userId, `/admin/bookings/${b.id}`)).toEqual([]); // support staff can't resolve bookings
  });

  it("a failed provider transfer or refund alerts finance staff only, and never more than 25 people", async () => {
    await admin.must("notifications.read", {});
    const b = await finished();
    stripeDouble.failNext.transfer = true;
    await b.customer.must("booking.confirm", { booking_id: b.id });
    const transfer = (await alerts(admin.userId, "/admin/finance")).filter((a) => a.read_at == null);
    expect(transfer.map((a) => a.title)).toEqual(["A provider transfer failed"]);
    expect(await alerts(ops.userId, "/admin/finance")).toEqual([]);

    await admin.must("notifications.read", {});
    const z = zone();
    const p = await provider(admin, { areas: z.outward, price: "50" });
    const customer = await signUp();
    const { id } = await customer.must("booking.create", { mode: "manual", listing_id: p.listingId, address_id: await addAddress(customer, z.postcode), ...scheduled });
    await p.client.must("booking.offer", { offer_id: await pendingOffer(id), accept: true });
    await completeCheckout((await customer.must("booking.pay", { booking_id: id })).url);
    stripeDouble.failNext.refund = true;
    await customer.must("booking.cancel", { booking_id: id, reason: "No longer needed" });
    expect(await booking(id)).toMatchObject({ status: "cancelled", paid_pence: 5000, refunded_pence: 0 }); // the cancellation itself stands
    expect((await alerts(admin.userId, "/admin/finance")).filter((a) => a.read_at == null).map((a) => a.title)).toEqual(["A refund did not complete"]);

    // Thirty support staff: the alert goes to the 25 longest-serving who can act, not to everyone.
    const now = Date.now();
    const extra = Array.from({ length: 30 }, (_, i) => `usr_bulk_${uniq()}_${i}`);
    await env.DB.batch(extra.flatMap((id) => [
      env.DB.prepare("INSERT INTO users (id, email, password_hash, name, created_at) VALUES (?,?,?,?,?)").bind(id, `${id}@example.test`, "x", "Bulk Agent", now),
      env.DB.prepare("INSERT INTO user_roles (user_id, role, created_at) VALUES (?,?,?)").bind(id, "support", now),
    ]));
    const flood = await (await signUp()).must<{ id: string }>("support.create", { subject: "Bounded", message: "How many people hear about this?" });
    expect((await row("SELECT COUNT(*) AS n FROM notifications WHERE link = ? AND kind = 'staff.alert'", `/admin/support/${flood.id}`))!.n).toBe(25);
    await env.DB.batch([env.DB.prepare("DELETE FROM notifications WHERE user_id LIKE 'usr_bulk_%'"), env.DB.prepare("DELETE FROM user_roles WHERE user_id LIKE 'usr_bulk_%'"), env.DB.prepare("DELETE FROM users WHERE id LIKE 'usr_bulk_%'")]);
  });
});

describe("assigning support cases", () => {
  it("a case can be handed to another active member of the support team, and the hand-over is audited", async () => {
    const customer = await signUp();
    const c = await customer.must<{ id: string; ref: string }>("support.create", { subject: "Invoice copy", message: "Please send a copy." });
    const view = await getCase(await agent.ctx(), c.id);
    expect(view.assignable.map((s) => s.id)).toEqual(expect.arrayContaining([admin.userId, agent.userId, colleague.userId]));
    expect(view.assignable.map((s) => s.id)).not.toContain(ops.userId);
    expect((await getCase(await customer.ctx(), c.id)).assignable).toEqual([]); // customers never see the staff list

    expect((await ops.call("support.update", { id: c.id, action: "assign_to", assign_to: agent.userId })).status).toBe(403);
    expect((await customer.call("support.update", { id: c.id, action: "assign_to", assign_to: agent.userId })).status).toBe(403);
    expect((await agent.call("support.update", { id: c.id, action: "assign_to" })).status).toBe(400);
    expect((await agent.call("support.update", { id: c.id, action: "assign_to", assign_to: ops.userId })).status).toBe(400); // not on the support team
    expect((await agent.call("support.update", { id: c.id, action: "assign_to", assign_to: customer.userId })).status).toBe(400);
    const leaver = await staff("support");
    await admin.must("admin.user.status", { user_id: leaver.userId, status: "suspended", reason: "Left the company" });
    expect((await agent.call("support.update", { id: c.id, action: "assign_to", assign_to: leaver.userId })).status).toBe(400);
    expect((await row("SELECT assigned_to FROM support_cases WHERE id = ?", c.id))!.assigned_to).toBeNull();

    await agent.must("support.update", { id: c.id, action: "assign_to", assign_to: colleague.userId });
    expect((await row("SELECT assigned_to FROM support_cases WHERE id = ?", c.id))!.assigned_to).toBe(colleague.userId);
    expect((await getCase(await agent.ctx(), c.id)).assignee).toBe("support tester");
    const audit = await rows<{ actor_id: string; meta: string }>("SELECT actor_id, meta FROM audit_log WHERE action = 'case.assign' AND entity_id = ?", c.id);
    expect(audit).toHaveLength(1);
    expect(audit[0].actor_id).toBe(agent.userId);
    expect(JSON.parse(audit[0].meta)).toEqual({ assigned_to: colleague.userId });
    expect((await row("SELECT type, note FROM events WHERE entity_type = 'case' AND entity_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", c.id))).toEqual({ type: "assigned", note: "To support tester" });
    expect((await row("SELECT title FROM notifications WHERE user_id = ? AND link = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", colleague.userId, `/admin/support/${c.id}`))!.title).toBe("A support case was assigned to you");
  });
});

describe("staff viewing private documents", () => {
  it("is recorded in the audit log, once per person and file each hour; the owner's own views are not", async () => {
    const applicant = await signUp("Doc Owner");
    await applicant.must("provider.apply", { type: "individual", display_name: `Applicant ${uniq()}`, legal_name: "Doc Owner", phone: "07700 900222", base_postcode: "RM9 5XX", uk_wide: true, category_ids: ["cleaning"] });
    const doc = await document(applicant, "provider", "identity");
    const path = `/files/${doc.key.slice(8)}`;
    const views = () => rows<{ actor_id: string; meta: string; created_at: number }>("SELECT actor_id, meta, created_at FROM audit_log WHERE action = 'document.view' AND entity_id = ? ORDER BY created_at, rowid", doc.key);
    const open = async (c: Client) => { const res = await c.get(path); await res.arrayBuffer(); return res.status; };

    expect(await open(applicant)).toBe(200);
    expect(await open(agent)).toBe(404); // not permitted, so nothing was viewed
    expect(await open(anon())).toBe(404);
    expect(await views()).toEqual([]);

    expect(await open(ops)).toBe(200);
    expect(await open(ops)).toBe(200); // a reload
    const first = await views();
    expect(first.map((v) => v.actor_id)).toEqual([ops.userId]);
    expect(JSON.parse(first[0].meta)).toEqual({ owner: applicant.userId, document: doc.id });

    expect(await open(admin)).toBe(200);
    expect((await views()).map((v) => v.actor_id)).toEqual([ops.userId, admin.userId]);
    await row("UPDATE audit_log SET created_at = ? WHERE action = 'document.view' AND entity_id = ? AND actor_id = ? RETURNING id", Date.now() - 2 * 3_600_000, doc.key, ops.userId);
    expect(await open(ops)).toBe(200); // over an hour later
    expect((await views()).filter((v) => v.actor_id === ops.userId)).toHaveLength(2);

    // Public media isn't a private document: nothing is logged for it.
    const p = await provider(admin, { areas: zone().outward, stripe: false });
    const photo = await upload(p.client, "listing", PNG);
    await p.client.must("listing.save", { id: p.listingId, category_id: "cleaning", title: "Home clean", description: "A thorough clean.", pricing_type: "fixed", price_gbp: "50", allow_manual: true, allow_auto: true, image_key: photo });
    expect((await admin.get(`/media/${photo.slice(7)}`)).status).toBe(200);
    expect((await row("SELECT COUNT(*) AS n FROM audit_log WHERE entity_id = ?", photo))!.n).toBe(0);
  });
});

describe("expired checks", () => {
  it("in a regulated category, an accepted document that has expired takes the provider out of search, matching and publishing until it is replaced", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, category: "gas", expires_on: inDays(300), note: "Registration checked", stripe: false });
    await admin.must("admin.category.save", { id: "gas", parent_id: "trades-repairs", name: "Gas and heating", kind: "service", regulated: true, required_checks: "Current Gas Safe registration covering the work offered.", active: true, bookings_enabled: true });
    const licence = await document(p.client, "provider", "licence", inDays(30));
    await ops.must("admin.document.review", { id: licence.id, status: "accepted", note: "Checked against the register" });
    const ctx = await p.client.ctx();
    const listed = async () => (await searchListings(ctx, { category: "gas", postcode: z.postcode })).items.map((l) => l.id);
    expect(await listed()).toEqual([p.listingId]);
    expect((await getPublicProvider(ctx, p.client.userId))!.categories.map((c) => c.name)).toEqual(["Gas and heating"]);

    await lapse(licence.id);
    expect(await listed()).toEqual([]);
    expect((await getPublicProvider(ctx, p.client.userId))!.categories).toEqual([]); // the profile no longer shows the approval as current
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    expect((await customer.call("booking.create", { mode: "manual", listing_id: p.listingId, address_id: addressId, ...scheduled })).status).toBe(409);
    await p.client.must("listing.publish", { id: p.listingId, publish: false });
    const refused = await p.client.call("listing.publish", { id: p.listingId, publish: true });
    expect(refused.status).toBe(400);
    expect(refused.error?.message).toContain("expired");
    expect((await listOwnListings(ctx)).find((l) => l.id === p.listingId)).toMatchObject({ category_ok: 0, checks_expired: 1 });

    // A submitted replacement counts for nothing until staff accept it.
    const renewed = await document(p.client, "provider", "licence", inDays(365));
    expect((await p.client.call("listing.publish", { id: p.listingId, publish: true })).status).toBe(400);
    await ops.must("admin.document.review", { id: renewed.id, status: "accepted", note: "Renewal checked against the register" });
    await p.client.must("listing.publish", { id: p.listingId, publish: true });
    expect(await listed()).toEqual([p.listingId]);
    expect((await listOwnListings(ctx)).find((l) => l.id === p.listingId)).toMatchObject({ category_ok: 1, checks_expired: 0 });
    await customer.must("booking.create", { mode: "manual", listing_id: p.listingId, address_id: addressId, ...scheduled });
  });

  it("documents aren't a required check in an unregulated category, so an expired one there changes nothing", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, stripe: false });
    const insurance = await document(p.client, "provider", "insurance", inDays(30));
    await ops.must("admin.document.review", { id: insurance.id, status: "accepted", note: "" });
    await lapse(insurance.id);
    expect((await searchListings(await p.client.ctx(), { category: "cleaning", postcode: z.postcode })).items.map((l) => l.id)).toEqual([p.listingId]);
    expect((await listOwnListings(await p.client.ctx()))[0]).toMatchObject({ category_ok: 1, checks_expired: 0 });
  });

  it("a shopper/driver whose accepted document has expired is offered and can take nothing until a current one is accepted", async () => {
    const d = await signUp("Dee Driver");
    await d.must("driver.apply", { legal_name: "Dee Driver", phone: "07700 900777", base_postcode: "RM9 5XX", vehicle: "Car" });
    const licence = await document(d, "driver", "driving_licence", inDays(30));
    await ops.must("admin.document.review", { id: licence.id, status: "accepted", note: "" });
    await admin.must("admin.driver.review", { user_id: d.userId, action: "approve", reason: "Licence and right to work checked" });
    await d.must("driver.available", { available: true });
    const eligible = async () => { const ws = await driverWorkspace(await d.ctx()); return ws.profile !== null && ws.eligible; };
    const listedForStaff = async () => (await eligibleDrivers(await admin.ctx())).some((x) => x.user_id === d.userId);
    expect(await eligible()).toBe(true);
    expect(await listedForStaff()).toBe(true);
    expect((await d.call("driver.accept", { order_id: "ord_none" })).status).toBe(409); // eligible; there is simply no such order

    await lapse(licence.id);
    expect(await eligible()).toBe(false);
    expect(await listedForStaff()).toBe(false); // staff can't assign to them either
    expect((await d.call("driver.accept", { order_id: "ord_none" })).status).toBe(403);

    const renewed = await document(d, "driver", "driving_licence", inDays(365));
    expect(await eligible()).toBe(false);
    await ops.must("admin.document.review", { id: renewed.id, status: "accepted", note: "" });
    expect(await eligible()).toBe(true);
    expect(await listedForStaff()).toBe(true);
  });
});

describe("completion the customer never confirms", () => {
  const KEY = "completion_auto_confirm_hours";
  const age = (id: string, hours: number) => row("UPDATE bookings SET completed_at = ? WHERE id = ? RETURNING id", Date.now() - hours * 3_600_000, id);

  it("is off until the founder sets a period, then confirms and settles automatically, and says so", async () => {
    const def = (await adminSettings(await admin.ctx())).defs.find((d) => d.key === KEY)!;
    expect(def).toMatchObject({ type: "int", value: null, configured: false, group: "operations", unit: "hours" });

    const b = await finished();
    await age(b.id, 24 * 30);
    await runScheduled(env);
    expect((await booking(b.id)).customer_confirmed_at).toBeNull(); // not set: never automatic
    expect(transfersTo(b.acct)).toHaveLength(0);

    expect((await ops.call("admin.setting.update", { key: KEY, value: 48 })).status).toBe(403);
    expect((await admin.call("admin.setting.update", { key: KEY, value: 0 })).status).toBe(400);
    const tooLong = await admin.call("admin.setting.update", { key: KEY, value: 721 });
    expect(tooLong.status).toBe(400);
    expect(tooLong.error?.message).toContain("hours between 1 and 720");
    await setSetting(admin, KEY, 48);

    const recent = await finished();
    await age(recent.id, 47);
    await runScheduled(env);
    expect((await booking(recent.id)).customer_confirmed_at).toBeNull(); // still inside the period
    const confirmed = await booking(b.id);
    expect(confirmed.customer_confirmed_at).toBeGreaterThan(0);
    expect(confirmed.transfer_status).toBe("transferred");
    expect(transfersTo(b.acct).map((t) => t.amount)).toEqual([4500]); // the same settlement as a customer's own confirmation
    expect(await row("SELECT note, actor_id FROM events WHERE entity_type = 'booking' AND entity_id = ? AND type = 'completion_confirmed'", b.id)).toEqual({ note: "Confirmed automatically: the customer did not respond within 48 hours", actor_id: null });
    expect((await row("SELECT title FROM notifications WHERE user_id = ? AND link = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", b.customer.userId, `/account/bookings/${b.id}`))!.title).toBe("Booking confirmed automatically");
    await runScheduled(env); // safe to run again
    expect(transfersTo(b.acct)).toHaveLength(1);
    expect((await b.customer.call("booking.confirm", { booking_id: b.id })).status).toBe(409);

    // A customer who reported a problem is never confirmed automatically, even after staff put the booking back.
    const disputed = await finished();
    await disputed.customer.must("booking.dispute", { booking_id: disputed.id, reason: "Not finished." });
    await admin.must("admin.booking.resolve", { booking_id: disputed.id, outcome: "resume", reason: "Provider will return" });
    expect((await booking(disputed.id)).status).toBe("completed");
    await age(disputed.id, 100);
    await runScheduled(env);
    expect((await booking(disputed.id)).customer_confirmed_at).toBeNull();
    expect(transfersTo(disputed.acct)).toHaveLength(0);

    await admin.must("admin.setting.update", { key: KEY, unset: true });
    await age(recent.id, 100);
    await runScheduled(env);
    expect((await booking(recent.id)).customer_confirmed_at).toBeNull(); // switched off again
  });
});

describe("requests that can no longer happen", () => {
  const past = (id: string) => row("UPDATE bookings SET start_at = ?, end_at = ? WHERE id = ? RETURNING id", Date.now() - 2 * 3_600_000, Date.now() - 3_600_000, id);
  async function unassigned(timing: "scheduled" | "asap") {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, price: "40", stripe: false });
    const customer = await signUp();
    const { id } = await customer.must("booking.create", { mode: "auto", category_id: "cleaning", basis: "fixed", max_price_gbp: "80", address_id: await addAddress(customer, z.postcode), ...scheduled, timing });
    await p.client.must("booking.offer", { offer_id: await pendingOffer(id), accept: false });
    expect((await booking(id)).status).toBe("unassigned");
    return { p, customer, id };
  }

  it("a scheduled request with no provider or no agreed quote is closed, truthfully, once its start time has passed", async () => {
    const waiting = await unassigned("scheduled");
    const asap = await unassigned("asap");
    const stale = await unassigned("scheduled");
    await past(stale.id);

    const z = zone();
    const q = await provider(admin, { areas: z.outward, pricing: "quote", stripe: false });
    const customer = await signUp();
    const quoted = (await customer.must("booking.create", { mode: "manual", listing_id: q.listingId, address_id: await addAddress(customer, z.postcode), ...scheduled })).id as string;
    await q.client.must("booking.offer", { offer_id: await pendingOffer(quoted), accept: true });
    await q.client.must("booking.revision.propose", { booking_id: quoted, labour_gbp: "150", note: "Half a day" });
    expect((await booking(quoted)).status).toBe("quoted");
    await past(quoted);

    await expireStaleBookings(await admin.ctx());
    expect(await booking(stale.id)).toMatchObject({ status: "cancelled", cancel_reason: "Expired before a provider was agreed", cancelled_by: null, paid_pence: 0 });
    expect(await booking(quoted)).toMatchObject({ status: "cancelled", cancel_reason: "Expired before a quote was agreed", cancelled_by: null });
    expect((await booking(waiting.id)).status).toBe("unassigned"); // its time hasn't come yet
    expect((await booking(asap.id)).status).toBe("unassigned"); // ASAP requests have no start time to miss
    expect(await row("SELECT note, actor_id FROM events WHERE entity_id = ? AND type = 'cancelled'", stale.id)).toEqual({ note: "Expired before a provider was agreed", actor_id: null });
    expect((await row("SELECT title, body, kind FROM notifications WHERE user_id = ? AND link = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", stale.customer.userId, `/account/bookings/${stale.id}`))).toMatchObject({ title: "Booking cancelled", kind: "booking.cancelled" });
    expect((await row("SELECT title FROM notifications WHERE user_id = ? AND link = ?", q.client.userId, `/provider/jobs/${quoted}`))!.title).toBe("Booking cancelled"); // the provider who quoted is told too
    expect((await row("SELECT status FROM booking_revisions WHERE booking_id = ?", quoted))!.status).toBe("superseded");
    await expireStaleBookings(await admin.ctx()); // safe to run again
    expect((await row("SELECT COUNT(*) AS n FROM events WHERE entity_id = ? AND type = 'cancelled'", stale.id))!.n).toBe(1);
  });

  it("never closes anything that holds a customer's money", async () => {
    const held = await unassigned("scheduled");
    await past(held.id);
    await row("UPDATE bookings SET paid_pence = 4000 WHERE id = ? RETURNING id", held.id); // a state the product never produces; the guard still refuses it
    await runScheduled(env);
    expect((await booking(held.id)).status).toBe("unassigned");
    await row("UPDATE bookings SET paid_pence = 0 WHERE id = ? RETURNING id", held.id);
  });
});

describe("archiving listings", () => {
  it("an unpublished listing with no work under way can be archived and restored; nothing is deleted", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, stripe: false });
    const other = await provider(admin, { areas: z.outward, stripe: false });
    const id = p.listingId;
    expect((await other.client.call("listing.archive", { id })).status).toBe(404);
    expect((await (await signUp()).call("listing.archive", { id })).status).toBe(403);
    expect((await anon().call("listing.archive", { id })).status).toBe(401);
    const published = await p.client.call("listing.archive", { id });
    expect(published.status).toBe(409);
    expect(published.error?.message).toContain("Unpublish");
    expect((await p.client.call("listing.restore", { id })).status).toBe(409); // nothing to restore

    // A request waiting on this listing keeps it out of the archive.
    const customer = await signUp();
    const b = await customer.must("booking.create", { mode: "manual", listing_id: id, address_id: await addAddress(customer, z.postcode), ...scheduled });
    await p.client.must("listing.publish", { id, publish: false });
    const busy = await p.client.call("listing.archive", { id });
    expect(busy.status).toBe(409);
    expect(busy.error?.message).toContain("bookings");
    await customer.must("booking.cancel", { booking_id: b.id, reason: "Changed my mind" });

    await p.client.must("listing.archive", { id });
    const ctx = await p.client.ctx();
    expect((await listOwnListings(ctx)).map((l) => l.id)).not.toContain(id);
    const archived = await listOwnListings(ctx, { archived: true });
    expect(archived.map((l) => l.id)).toEqual([id]);
    expect(archived[0].archived_at).toBeGreaterThan(0);
    expect((await searchListings(ctx, { category: "cleaning", postcode: z.postcode })).items.map((l) => l.id)).toEqual([other.listingId]);
    expect((await p.client.call("listing.publish", { id, publish: true })).status).toBe(409);
    expect((await p.client.call("listing.save", { id, category_id: "cleaning", title: "Edited", description: "Edited while archived.", pricing_type: "fixed", price_gbp: "50", allow_manual: true, allow_auto: true })).status).toBe(409);
    expect((await p.client.call("listing.archive", { id })).status).toBe(409); // already archived
    expect((await row("SELECT listing_id FROM bookings WHERE id = ?", b.id))!.listing_id).toBe(id); // history keeps its reference

    await p.client.must("listing.restore", { id });
    expect(await row("SELECT status, archived_at FROM listings WHERE id = ?", id)).toEqual({ status: "draft", archived_at: null });
    expect((await listOwnListings(ctx)).map((l) => l.id)).toContain(id);
    await p.client.must("listing.publish", { id, publish: true });

    await admin.must("admin.listing.moderate", { id, action: "suspend", note: "Under review" });
    expect((await p.client.call("listing.archive", { id })).status).toBe(403); // a suspended listing stays where staff can see it
  });
});

describe("provider photo", () => {
  it("can be replaced or removed, and the old file goes with it", async () => {
    const p = await provider(admin, { areas: zone().outward, stripe: false });
    const profile = { display_name: "Pat's Cleaning", phone: "07700 900456", base_postcode: "RM9 5XX", uk_wide: true };
    const photo = () => row("SELECT avatar_key FROM provider_profiles WHERE user_id = ?", p.client.userId).then((r) => r!.avatar_key as string | null);
    expect(await p.client.must("provider.avatar.remove")).toEqual({ removed: false });

    const first = await upload(p.client, "avatar", PNG);
    await p.client.must("provider.profile", { ...profile, avatar_key: first });
    expect(await photo()).toBe(first);
    const second = await upload(p.client, "avatar", PNG);
    await p.client.must("provider.profile", { ...profile, avatar_key: second });
    expect(await stored(first)).toEqual({ row: false, file: false }); // replaced, not left behind
    await p.client.must("provider.profile", profile); // saving without a new photo keeps the current one
    expect(await photo()).toBe(second);
    expect(await stored(second)).toEqual({ row: true, file: true });

    expect((await anon().call("provider.avatar.remove")).status).toBe(401);
    expect((await (await signUp()).call("provider.avatar.remove")).status).toBe(404); // no provider profile
    expect(await p.client.must("provider.avatar.remove")).toEqual({ removed: true });
    expect(await photo()).toBeNull();
    expect(await stored(second)).toEqual({ row: false, file: false });
    expect((await anon().get(`/media/${second.slice(7)}`)).status).toBe(404);
    expect((await row("SELECT display_name FROM provider_profiles WHERE user_id = ?", p.client.userId))!.display_name).toBe("Pat's Cleaning");

    await admin.must("admin.provider.review", { user_id: p.client.userId, action: "suspend", reason: "Complaint" });
    expect((await p.client.call("provider.avatar.remove")).status).toBe(403);
  });
});

describe("scheduled transfer retries", () => {
  /** Confirmed complete with £20 of an approved price increase still unpaid. */
  async function partPaid() {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, price: "50" });
    const customer = await signUp();
    const { id } = await customer.must("booking.create", { mode: "manual", listing_id: p.listingId, address_id: await addAddress(customer, z.postcode), ...scheduled });
    await p.client.must("booking.offer", { offer_id: await pendingOffer(id), accept: true });
    await completeCheckout((await customer.must("booking.pay", { booking_id: id })).url);
    await p.client.must("booking.progress", { booking_id: id, to: "in_progress" });
    const rev = await p.client.must("booking.revision.propose", { booking_id: id, labour_gbp: "70", note: "Extra room" });
    await customer.must("booking.revision.respond", { revision_id: rev.id, accept: true });
    await p.client.must("booking.progress", { booking_id: id, to: "completed" });
    await customer.must("booking.confirm", { booking_id: id });
    await row("UPDATE bookings SET completed_at = ? WHERE id = ? RETURNING id", Date.now() - 3_600_000, id);
    const acct = (await row("SELECT stripe_account_id AS a FROM provider_profiles WHERE user_id = ?", p.client.userId))!.a as string;
    return { p, customer, id, acct };
  }

  it("leave a hold that only the customer's payment can lift, and that payment settles it at once", async () => {
    const b = await partPaid();
    expect(await booking(b.id)).toMatchObject({ transfer_status: "blocked", transfer_hold_reason: HOLD_UNPAID });
    await runScheduled(env);
    expect(await booking(b.id)).toMatchObject({ transfer_status: "blocked", transfer_hold_reason: HOLD_UNPAID });
    expect(transfersTo(b.acct)).toHaveLength(0);
    await completeCheckout((await b.customer.must("booking.pay", { booking_id: b.id })).url);
    expect(await booking(b.id)).toMatchObject({ transfer_status: "transferred", transfer_hold_reason: null, paid_pence: 7000 });
    expect(transfersTo(b.acct).map((t) => t.amount)).toEqual([6300]);

    // The scheduled job doesn't re-examine this kind of hold at all; a hold a retry can fix is still retried.
    const skipped = await partPaid();
    await row("UPDATE bookings SET paid_pence = total_pence WHERE id = ? RETURNING id", skipped.id); // not a state the product produces: it only shows the job didn't look
    await runScheduled(env);
    expect(transfersTo(skipped.acct)).toHaveLength(0);
    await row("UPDATE bookings SET transfer_hold_reason = 'Insufficient funds in the platform balance' WHERE id = ? RETURNING id", skipped.id);
    await runScheduled(env);
    expect(transfersTo(skipped.acct).map((t) => t.amount)).toEqual([6300]);
  });
});
