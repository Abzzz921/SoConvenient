import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { adminSettings, listAudit, overview, staffListReviews } from "../app/.server/admin";
import { actionNames, handleApi, runScheduled } from "../app/.server/api";
import { getCase, getRequest, getThread, listNotifications, unreadCount } from "../app/.server/comms";
import { getProviderRecord, listCategories } from "../app/.server/providers";
import { type Client, ORIGIN, addAddress, anon, completeCheckout, openServices, provider, serviceFor, row, rows, signUp, staff, tomorrow, zone } from "./helpers";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const PDF = new TextEncoder().encode("%PDF-1.4\n%test\n");

async function upload(c: Client, purpose: string, bytes: Uint8Array, name = "photo.png", type = "image/png") {
  const form = new FormData();
  form.set("purpose", purpose);
  form.set("file", new File([bytes as Uint8Array<ArrayBuffer>], name, { type }));
  const res = (await handleApi(new Request(`${ORIGIN}/api/upload`, { method: "POST", headers: { Origin: ORIGIN, Cookie: c.cookie, "CF-Connecting-IP": c.ip }, body: form }), env))!;
  return { status: res.status, body: (await res.json()) as { ok: boolean; data: { key: string; url: string } } };
}

describe("a fresh installation", () => {
  it("contains no operational or demonstration data — only taxonomy and configuration", async () => {
    for (const table of ["users", "user_roles", "sessions", "provider_profiles", "driver_profiles", "listings", "bookings", "booking_offers", "reviews", "orders", "order_items", "products", "variants", "branches", "coverage_areas", "delivery_slots", "payments", "refunds", "transfers", "ledger", "messages", "notifications", "support_cases", "custom_requests", "driver_earnings", "audit_log", "uploads"]) {
      expect((await row(`SELECT COUNT(*) AS n FROM ${table}`))!.n, table).toBe(0);
    }
    expect((await row("SELECT COUNT(*) AS n FROM categories WHERE kind = 'service' AND parent_id IS NULL"))!.n).toBeGreaterThanOrEqual(20);
    expect((await row("SELECT COUNT(*) AS n FROM retailers WHERE active = 1"))!.n).toBe(0);
    expect(await rows("SELECT key, value FROM settings")).toEqual([{ key: "grocery_fee_pence", value: "499" }]);
  });

  it("starts with every unconfirmed business rule explicitly unconfigured and both checkouts closed", async () => {
    const admin = await staff("admin");
    const s = await adminSettings(await admin.ctx());
    const values = Object.fromEntries(s.defs.map((i) => [i.key, i.value]));
    expect(values).toMatchObject({ grocery_fee_pence: 499, general_fee_pence: null, grocery_min_pence: null, driver_fee_pence: null, commission_on_materials: null, services_live: false, retail_live: false, tips_enabled: false, gate_terms: false });
    expect(s.services.ok).toBe(false);
    expect(s.grocery.ok).toBe(false);
    expect(s.general.blockers.join(" ")).toContain("General retail shopping and delivery fee is not set");
    const o = await overview(await admin.ctx());
    expect(o.money).toMatchObject({ gross: 0, revenue: 0, commission: 0 });
    expect(o.counts).toMatchObject({ providers: 0, drivers: 0, listings: 0, products: 0 });
  });

  it("regulated categories are closed until staff enable them", async () => {
    const flat = await listCategories(env.DB, "service", true);
    const gas = flat.find((c) => c.id === "gas")!;
    expect(gas).toMatchObject({ regulated: 1, bookings_enabled: 0 });
    expect(flat.filter((c) => c.regulated === 1).every((c) => c.bookings_enabled === 0 && c.required_checks)).toBe(true);
    expect(flat.find((c) => c.id === "cleaning")).toMatchObject({ regulated: 0, bookings_enabled: 1 });
  });

  it("exposes only documented API actions and crawl rules that hide private areas", async () => {
    expect(actionNames().length).toBeGreaterThan(80);
    expect(actionNames().filter((n) => /demo|seed|fake|mock|test/i.test(n))).toEqual([]);
    const robots = await (await anon().get("/robots.txt")).text();
    for (const p of ["/account", "/provider", "/driver", "/admin", "/api/", "/files/"]) expect(robots).toContain(`Disallow: ${p}`);
    const sitemap = await (await anon().get("/sitemap.xml")).text();
    expect(sitemap).toContain("/services/cleaning");
    expect(sitemap).not.toMatch(/admin|account|provider\/|driver\//);
  });
});

describe("support, requests and messages", () => {
  let admin: Client;
  beforeAll(async () => {
    admin = await staff("admin");
  });

  it("guests and customers can open cases; only support staff and the requester can read them", async () => {
    expect((await anon().call("support.create", { subject: "Question", message: "Do you cover Romford?" })).status).toBe(400); // guests must leave contact details
    const guest = await anon().must("support.create", { subject: "Question", message: "Do you cover Romford?", contact_name: "Gail Guest", contact_email: "gail@example.test" });
    expect(guest.ref).toMatch(/^SC-/);
    const customer = await signUp("Carla Customer");
    const mine = await customer.must("support.create", { subject: "Can't change my address", message: "The form shows an error." });
    const other = await signUp();
    await expect(getCase(await other.ctx(), mine.id)).rejects.toMatchObject({ status: 404 });
    expect((await other.call("message.send", { type: "case", id: mine.id, body: "let me in" })).status).toBe(404);
    const ops = await staff("operations");
    expect((await ops.call("support.update", { id: mine.id, action: "assign_me" })).status).toBe(403);
    const agent = await staff("support");
    await agent.must("support.update", { id: mine.id, action: "assign_me" });
    await agent.must("message.send", { type: "case", id: mine.id, body: "Thanks — which postcode are you entering?" });
    const thread = await getThread(await customer.ctx(), "case", mine.id);
    expect(thread.messages.map((m) => [m.sender, m.mine])).toEqual([["Carla", true], ["SoConvenient support", false]]); // staff identities stay private
    expect(await unreadCount(await customer.ctx())).toBe(1);
    expect((await agent.call("support.update", { id: mine.id, action: "resolve" })).status).toBe(400); // a resolution note is required
    await agent.must("support.update", { id: mine.id, action: "resolve", resolution: "Postcode format fixed by customer." });
    expect((await getCase(await customer.ctx(), mine.id)).case).toMatchObject({ status: "resolved", resolution: "Postcode format fixed by customer." });
    // A case can only be linked to a booking or order the requester is party to.
    expect((await other.call("support.create", { subject: "x", message: "y", entity_type: "booking", entity_id: "bkg_someone_elses" })).status).toBe(404);
  });

  it("custom requests are reviewed by staff and never create a booking, order or charge on their own", async () => {
    const customer = await signUp("Rae Requester");
    expect((await anon().call("request.create", { kind: "service", title: "Piano tuner", description: "Upright piano" })).status).toBe(401);
    const key = (await upload(customer, "request", PDF, "spec.pdf", "application/pdf")).body.data.key;
    const req = await customer.must("request.create", { kind: "service", title: "Piano tuner for an upright", description: "Needs tuning before a recital next month.", postcode: "rm9 5xx", attachment_keys: [key] });
    expect(req.ref).toMatch(/^SR-/);
    const stranger = await signUp();
    await expect(getRequest(await stranger.ctx(), req.id)).rejects.toMatchObject({ status: 404 });
    expect((await stranger.get(`/files/${key.slice(8)}`)).status).toBe(404);
    expect((await customer.get(`/files/${key.slice(8)}`)).status).toBe(200);
    expect((await stranger.call("request.decide", { id: req.id, status: "approved", note: "sure" })).status).toBe(403);
    const ops = await staff("operations");
    expect((await ops.get(`/files/${key.slice(8)}`)).status).toBe(200);
    await ops.must("request.decide", { id: req.id, status: "info_requested", note: "Which day suits you best?" });
    await customer.must("message.send", { type: "request", id: req.id, body: "Any weekday afternoon." });
    await ops.must("request.decide", { id: req.id, status: "approved", note: "We'll look for a tuner and email you a quote to approve." });
    const view = await getRequest(await customer.ctx(), req.id);
    expect(view.request).toMatchObject({ status: "approved", postcode: "RM9 5XX" });
    expect(view.thread.messages).toHaveLength(3);
    expect(view.attachments).toHaveLength(1);
    for (const t of ["bookings", "orders", "payments"]) expect((await row(`SELECT COUNT(*) AS n FROM ${t}`))!.n, t).toBe(0);
    expect((await listNotifications(await customer.ctx(), {})).items[0].title).toBe("Your request was approved for follow-up");
    await customer.must("notifications.read", {});
    expect(await unreadCount(await customer.ctx())).toBe(0);
  });

  it("booking conversations are limited to the customer, the assigned provider and staff", async () => {
    await openServices(admin);
    const z = zone();
    const p = await provider(admin, { areas: z.outward });
    const customer = await signUp("Mo Messenger");
    const { id } = await customer.must("booking.create", { ...(await serviceFor(p.listingId)), address_id: await addAddress(customer, z.postcode), timing: "scheduled", urgent: false, date: tomorrow(), time: "10:00", description: "Two-bed flat", consent: true });
    expect((await customer.call("message.send", { type: "booking", id, body: "Hello?" })).status).toBe(409); // nobody is assigned yet
    expect((await p.client.call("message.send", { type: "booking", id, body: "Hi" })).status).toBe(404); // an offer alone gives no access
    await p.client.must("booking.offer", { offer_id: (await row("SELECT id FROM booking_offers WHERE booking_id = ?", id))!.id, accept: true, available: true });
    await customer.must("message.send", { type: "booking", id, body: "Please ring the top bell." });
    await p.client.must("message.send", { type: "booking", id, body: "Will do." });
    expect((await (await signUp()).call("message.send", { type: "booking", id, body: "spam" })).status).toBe(404);
    expect((await customer.call("message.send", { type: "booking", id, body: "" })).status).toBe(422);
    const thread = await getThread(await p.client.ctx(), "booking", id);
    expect(thread.messages.map((m) => m.body)).toEqual(["Please ring the top bell.", "Will do."]);
    expect((await row("SELECT title FROM notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", p.client.userId))!.title).toContain("message");
    await customer.must("booking.cancel", { booking_id: id, reason: "No longer needed" });
    expect((await p.client.call("message.send", { type: "booking", id, body: "Still there?" })).status).toBe(409);
  });
});

describe("uploads", () => {
  it("accepts only real images/PDFs, by content rather than by name", async () => {
    const user = await signUp();
    expect((await upload(anon(), "avatar", PNG)).status).toBe(401);
    expect((await upload(user, "avatar", new TextEncoder().encode("<script>alert(1)</script>"), "evil.png")).status).toBe(400);
    expect((await upload(user, "avatar", PDF, "cv.png")).status).toBe(400); // PDFs are not images
    expect((await upload(user, "nonsense", PNG)).status).toBe(400);
    expect((await upload(user, "product", PNG)).status).toBe(403); // catalogue images are staff-only
    const ok = await upload(user, "avatar", PNG, "../../etc/passwd.png");
    expect(ok.status).toBe(200);
    expect(ok.body.data.key).toMatch(new RegExp(`^public/avatar/${user.userId}/[A-Za-z0-9_-]+\\.png$`)); // server-generated key
    const served = await anon().get(ok.body.data.url);
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe("image/png");
    expect(served.headers.get("X-Content-Type-Options")).toBe("nosniff");
    await served.arrayBuffer();
  });

  it("keeps verification documents private to the applicant and vetting staff", async () => {
    const applicant = await signUp("Doc Owner");
    await applicant.must("provider.apply", { type: "individual", display_name: "Doc Owner", legal_name: "Doc Owner", phone: "07700 900222", business_address: "1 Trade Yard, Dagenham, RM9 5XX", base_postcode: "RM9 5XX", uk_wide: true, category_ids: ["cleaning"] });
    const { key } = (await upload(applicant, "document", PDF, "insurance.pdf", "application/pdf")).body.data;
    await applicant.must("document.add", { context: "provider", kind: "insurance", upload_key: key, expires_on: "2031-01-01" });
    expect((await applicant.call("document.add", { context: "provider", kind: "insurance", upload_key: key })).status).toBe(400); // a file is attached once
    const path = `/files/${key.slice(8)}`;
    expect((await anon().get(path)).status).toBe(404);
    expect((await (await signUp()).get(path)).status).toBe(404);
    expect((await (await staff("support")).get(path)).status).toBe(404); // support staff don't vet documents
    const ops = await staff("operations");
    const res = await ops.get(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    await res.arrayBuffer();
    const doc = (await row("SELECT id FROM documents WHERE upload_key = ?", key))!.id;
    await ops.must("admin.document.review", { id: doc, status: "accepted", note: "Policy schedule matches" });
    expect((await row("SELECT status FROM documents WHERE id = ?", doc))!.status).toBe("accepted");
    // Never-attached uploads are cleaned up; attached ones are kept.
    const orphan = (await upload(applicant, "evidence", PNG)).body.data.key;
    await row("UPDATE uploads SET created_at = ? WHERE key = ? RETURNING key", Date.now() - 2 * 86_400_000, orphan);
    await row("UPDATE uploads SET created_at = ? WHERE key = ? RETURNING key", Date.now() - 2 * 86_400_000, key);
    await runScheduled(env);
    expect(await row("SELECT 1 AS x FROM uploads WHERE key = ?", orphan)).toBeNull();
    expect(await env.BUCKET!.head(orphan)).toBeNull();
    expect(await env.BUCKET!.head(key)).not.toBeNull();
  });
});

describe("moderation and audit", () => {
  it("reported reviews can be hidden by staff, and ratings only count published reviews", async () => {
    const admin = await staff("admin");
    await openServices(admin).catch(() => {});
    const z = zone();
    const p = await provider(admin, { areas: z.outward });
    const customer = await signUp();
    const { id } = await customer.must("booking.create", { ...(await serviceFor(p.listingId)), address_id: await addAddress(customer, z.postcode), timing: "scheduled", urgent: false, date: tomorrow(), time: "14:00", description: "Clean", consent: true });
    await p.client.must("booking.offer", { offer_id: (await row("SELECT id FROM booking_offers WHERE booking_id = ?", id))!.id, accept: true, available: true });
    await completeCheckout((await customer.must("booking.pay", { booking_id: id })).url);
    for (const to of ["in_progress", "completed"]) await p.client.must("booking.progress", { booking_id: id, to });
    await customer.must("booking.review", { booking_id: id, rating: 1, body: "Abusive text here" });
    const review = (await row("SELECT id FROM reviews WHERE booking_id = ?", id))!.id;
    expect((await getProviderRecord(await customer.ctx(), p.client.userId))!.reviews).toHaveLength(1);
    await p.client.must("review.report", { review_id: review, reason: "Abusive language" });
    expect((await p.client.call("review.report", { review_id: review, reason: "again" })).status).toBe(409);
    expect((await p.client.call("admin.review.moderate", { id: review, action: "hide", reason: "self-serve" })).status).toBe(403); // providers cannot remove their own reviews
    const mod = await staff("support");
    expect((await staffListReviews(await mod.ctx(), { filter: "reported" })).items.map((r) => r.id)).toContain(review);
    await mod.must("admin.review.moderate", { id: review, action: "hide", reason: "Breaches review policy" });
    const profile = (await getProviderRecord(await customer.ctx(), p.client.userId))!;
    expect(profile.reviews).toHaveLength(0);
    expect(profile.stats).toMatchObject({ rating: null, review_count: 0 });
    const audit = await listAudit(await admin.ctx(), { q: "review", page: 1 });
    expect(audit.items.some((a) => a.entity_id === review && a.reason === "Breaches review policy")).toBe(true);
    await expect(listAudit(await mod.ctx(), { q: null, page: 1 })).rejects.toMatchObject({ status: 403 }); // the audit log is admin-only
  });

  it("staff can suspend a listing; categories can be added, reordered and switched off", async () => {
    const admin = await staff("admin");
    const z = zone();
    const p = await provider(admin, { areas: z.outward });
    const ops = await staff("operations");
    await ops.must("admin.listing.moderate", { id: p.listingId, action: "suspend", note: "Misleading description" });
    expect((await p.client.call("listing.publish", { id: p.listingId, publish: true })).status).toBe(403);
    await ops.must("admin.listing.moderate", { id: p.listingId, action: "restore", note: "Description corrected" });
    const made = await ops.must("admin.category.save", { name: "Chimney sweeping", kind: "service", parent_id: "home-maintenance", active: true, bookings_enabled: true });
    expect((await row("SELECT slug, parent_id FROM categories WHERE id = ?", made.id))).toEqual({ slug: "chimney-sweeping", parent_id: "home-maintenance" });
    await ops.must("admin.category.move", { id: made.id, direction: "up" });
    await ops.must("admin.category.save", { id: made.id, name: "Chimney sweeping", kind: "service", parent_id: "home-maintenance", active: false, bookings_enabled: true });
    expect((await listCategories(env.DB, "service", false)).some((c) => c.id === made.id)).toBe(false);
    expect((await listCategories(env.DB, "service", true)).some((c) => c.id === made.id)).toBe(true);
    expect((await (await staff("support")).call("admin.listing.moderate", { id: p.listingId, action: "suspend", note: "x" })).status).toBe(403);
  });
});
