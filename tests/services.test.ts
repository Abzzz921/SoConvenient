import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { getUser, listUsers, overview } from "../app/.server/admin";
import { expireStaleBookings, getBooking, listProviderJobs, staffCandidates, staffFindProviders, staffListBookings } from "../app/.server/bookings";
import { getThread } from "../app/.server/comms";
import { searchListings, serviceSummary } from "../app/.server/providers";
import { stripeDouble } from "./stripe-double";
import { type Client, type ProviderOpts, PDF, addAddress, anon, completeCheckout, inDays, openServices, provider, serviceFor, row, rows, setSetting, signUp, staff, tomorrow, uniq, upload, zone } from "./helpers";

let admin: Client;
beforeAll(async () => {
  admin = await staff("admin");
});

const scheduled = (extra: Record<string, unknown> = {}) => ({ timing: "scheduled", urgent: false, date: tomorrow(), time: "10:00", description: "Please bring your own equipment.", consent: true, ...extra });
const manual = async (listingId: string, addressId: string, extra: Record<string, unknown> = {}) => ({ ...(await serviceFor(listingId)), address_id: addressId, ...scheduled(extra) });
const auto = (addressId: string, extra: Record<string, unknown> = {}) => ({ category_id: "cleaning", basis: "fixed", max_price_gbp: "80", address_id: addressId, ...scheduled(extra) });
const status = async (id: string) => (await row("SELECT status FROM bookings WHERE id = ?", id))!.status as string;
const pendingOffer = async (bookingId: string, providerId: string) => (await row("SELECT id FROM booking_offers WHERE booking_id = ? AND provider_id = ? AND status = 'pending'", bookingId, providerId))?.id as string | undefined;
const account = async (providerId: string) => (await row("SELECT stripe_account_id FROM provider_profiles WHERE user_id = ?", providerId))!.stripe_account_id as string;
const transfersTo = (acct: string) => [...stripeDouble.transfers.values()].filter((t) => t.destination === acct);
const sessionOf = (url: string) => stripeDouble.sessions.get(url.split("/").pop()!)!;

/** Customer + provider + an accepted booking in a fresh postcode district. */
async function accepted(opts: ProviderOpts = {}, bookingExtra: Record<string, unknown> = {}) {
  const z = zone();
  const p = await provider(admin, { areas: z.outward, ...opts });
  const customer = await signUp("Casey Customer");
  const addressId = await addAddress(customer, z.postcode);
  const { id } = await customer.must("booking.create", await manual(p.listingId, addressId, bookingExtra));
  await p.client.must("booking.offer", { offer_id: await pendingOffer(id, p.client.userId), accept: true, available: true });
  return { z, p, customer, id, addressId };
}
async function paid(opts: ProviderOpts = {}) {
  const ctx = await accepted(opts);
  const { url } = await ctx.customer.must("booking.pay", { booking_id: ctx.id });
  const session = await completeCheckout(url);
  return { ...ctx, session };
}
async function completed(opts: ProviderOpts = {}) {
  const ctx = await paid(opts);
  await ctx.p.client.must("booking.progress", { booking_id: ctx.id, to: "en_route" });
  await ctx.p.client.must("booking.progress", { booking_id: ctx.id, to: "in_progress" });
  await ctx.p.client.must("booking.progress", { booking_id: ctx.id, to: "completed" });
  return ctx;
}

describe("launch gates", () => {
  it("refuses bookings and refuses to open until every prerequisite is confirmed", async () => {
    const z = zone();
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    expect((await customer.call("booking.create", auto(addressId))).status).toBe(503);
    const early = await admin.call("admin.setting.update", { key: "services_live", value: true, reason: "too early" });
    expect(early.status).toBe(400);
    expect(early.error?.message).toContain("not confirmed");
    expect((await admin.call("admin.setting.update", { key: "gate_terms", value: true })).status).toBe(400); // a reason is mandatory
    await openServices(admin);
    expect((await row("SELECT COUNT(*) AS n FROM audit_log WHERE entity_id = 'services_live'"))!.n).toBe(1);
  });
});

describe("provider onboarding and listings", () => {
  it("only approved providers can list, and only in approved categories", async () => {
    const applicant = await signUp("New Provider");
    const listing = { title: "Home clean", description: "Thorough clean", pricing_type: "fixed", price_gbp: "45" };
    expect((await applicant.call("listing.save", { ...listing, category_id: "cleaning" })).status).toBe(403);
    await applicant.must("provider.apply", { type: "individual", display_name: "Sparkle", legal_name: "New Provider", phone: "07700 900111", business_address: "1 Trade Yard, Dagenham, RM9 5XX", base_postcode: "RM9 5XX", uk_wide: false, areas: "RM", category_ids: ["cleaning", "gas"] });
    expect((await applicant.call("provider.flags", { online: true })).status).toBe(403); // application still pending
    await admin.must("admin.provider.review", { user_id: applicant.userId, action: "approve", reason: "ID verified" });
    expect((await applicant.call("listing.save", { ...listing, category_id: "cleaning" })).status).toBe(400); // category still pending
    await admin.must("admin.provider.category", { user_id: applicant.userId, category_id: "cleaning", status: "approved" });
    await applicant.must("listing.save", { ...listing, category_id: "domestic-cleaning" }); // sub-category of an approved category
    expect((await applicant.call("listing.save", { ...listing, category_id: "gas" })).status).toBe(400); // regulated, not approved
    expect((await applicant.call("listing.save", { ...listing, category_id: "cleaning", price_gbp: "" })).status).toBe(400);
  });

  it("an expired regulated approval removes the provider from search and matching", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, category: "gas", expires_on: inDays(30), note: "Registration checked" });
    await admin.must("admin.category.save", { id: "gas", parent_id: "trades-repairs", name: "Gas and heating", kind: "service", regulated: true, required_checks: "Current Gas Safe registration covering the work offered.", active: true, bookings_enabled: true });
    const ctx = await p.client.ctx();
    expect((await searchListings(ctx, { category: "gas", postcode: z.postcode })).items.map((l) => l.id)).toContain(p.listingId);
    expect((await admin.call("admin.provider.category", { user_id: p.client.userId, category_id: "gas", status: "approved", expires_on: inDays(-1), note: "x" })).status).toBe(400); // approvals cannot be back-dated
    expect((await admin.call("admin.provider.category", { user_id: p.client.userId, category_id: "gas", status: "approved", expires_on: "", note: "" })).status).toBe(400); // regulated work needs evidence and an expiry
    await row("UPDATE provider_categories SET expires_at = ? WHERE provider_id = ? AND category_id = 'gas' RETURNING 1 AS x", Date.now() - 1000, p.client.userId); // time passes
    expect((await searchListings(ctx, { category: "gas", postcode: z.postcode })).items).toHaveLength(0);
    const customer = await signUp();
    expect((await customer.call("booking.create", await manual(p.listingId, await addAddress(customer, z.postcode)))).status).toBe(409);
    expect((await p.client.call("listing.publish", { id: p.listingId, publish: true })).status).toBe(400);
  });

  it("search shows only real, bookable, in-area listings", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, price: "37.50" });
    const draft = await provider(admin, { areas: z.outward });
    await draft.client.must("listing.publish", { id: draft.listingId, publish: false });
    const ctx = await p.client.ctx();
    const found = await searchListings(ctx, { category: "cleaning", postcode: z.postcode });
    expect(found.items.map((l) => l.id)).toEqual([p.listingId]);
    expect(found.items[0]).toMatchObject({ price_pence: 3750, review_count: 0, rating: null });
    expect((await searchListings(ctx, { category: "cleaning", postcode: zone().postcode })).items).toHaveLength(0);
    await admin.must("admin.provider.review", { user_id: p.client.userId, action: "suspend", reason: "Complaint under investigation" });
    expect((await searchListings(ctx, { category: "cleaning", postcode: z.postcode })).items).toHaveLength(0);
    expect(await serviceSummary(ctx, { category: "cleaning", postcode: z.postcode })).toMatchObject({ providers: 0, fixedFrom: null });
  });
});

describe("fixed-price booking, end to end", () => {
  it("request → accept → pay → progress → confirm → provider transfer, with 10% commission", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, price: "50" });
    const customer = await signUp("Casey Customer");
    const addressId = await addAddress(customer, z.postcode);
    expect((await customer.call("booking.create", await manual(p.listingId, addressId, { consent: false }))).status).toBe(400);
    const { id } = await customer.must("booking.create", await manual(p.listingId, addressId));
    expect(await status(id)).toBe("matching");

    // Before accepting, the provider sees the area but not the street address or phone number.
    const offered = await getBooking(await p.client.ctx(), id);
    expect(offered.viewer).toBe("offered");
    expect(offered.booking.address).toBeNull();
    expect(offered.customer?.phone).toBeNull();
    expect(offered.customer?.name).toBe("Casey");
    // Unrelated accounts cannot see it at all.
    await expect(getBooking(await (await signUp()).ctx(), id)).rejects.toMatchObject({ status: 404 });

    expect((await p.client.call("booking.progress", { booking_id: id, to: "en_route" })).status).toBe(404); // not assigned yet
    await p.client.must("booking.offer", { offer_id: offered.myOffer!.id, accept: true, available: true });
    expect(await row("SELECT status, total_pence, commission_pence, entitlement_pence, payment_status FROM bookings WHERE id = ?", id)).toEqual({ status: "accepted", total_pence: 5000, commission_pence: 500, entitlement_pence: 4500, payment_status: "unpaid" });
    expect((await getBooking(await p.client.ctx(), id)).booking.address?.line1).toBe("1 Test Street");
    expect((await p.client.call("booking.progress", { booking_id: id, to: "en_route" })).status).toBe(409); // unpaid work cannot start

    const { url } = await customer.must("booking.pay", { booking_id: id });
    expect(sessionOf(url)).toMatchObject({ amount_total: 5000, currency: "gbp" });
    expect(await status(id)).toBe("accepted"); // creating a checkout is not payment
    await completeCheckout(url);
    expect(await row("SELECT status, payment_status, paid_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "confirmed", payment_status: "paid", paid_pence: 5000 });
    expect((await customer.call("booking.pay", { booking_id: id })).status).toBe(409); // nothing more to pay

    expect((await p.client.call("booking.progress", { booking_id: id, to: "completed" })).status).toBe(409); // cannot skip the work
    await p.client.must("booking.progress", { booking_id: id, to: "en_route" });
    await p.client.must("booking.progress", { booking_id: id, to: "in_progress" });
    expect((await customer.call("booking.confirm", { booking_id: id })).status).toBe(409);
    await p.client.must("booking.progress", { booking_id: id, to: "completed" });
    const acct = await account(p.client.userId);
    expect(transfersTo(acct)).toHaveLength(0); // no payout before the customer confirms

    await customer.must("booking.confirm", { booking_id: id });
    expect(await row("SELECT status, transfer_status FROM bookings WHERE id = ?", id)).toEqual({ status: "completed", transfer_status: "transferred" });
    expect(transfersTo(acct).map((t) => t.amount)).toEqual([4500]);
    expect((await customer.call("booking.confirm", { booking_id: id })).status).toBe(409); // cannot settle twice
    expect(transfersTo(acct)).toHaveLength(1);

    const ledger = await rows("SELECT type, amount_pence FROM ledger WHERE entity_id = ?", id);
    expect(ledger).toEqual(expect.arrayContaining([{ type: "payment", amount_pence: 5000 }, { type: "commission", amount_pence: 500 }, { type: "transfer", amount_pence: -4500 }]));
    const timeline = (await getBooking(await customer.ctx(), id)).events.map((e) => e.type);
    expect(timeline).toEqual(expect.arrayContaining(["requested", "provider_assigned", "en_route", "in_progress", "completed", "completion_confirmed"]));
    const jobs = await listProviderJobs(await p.client.ctx());
    expect(jobs.past.map((j) => j.id)).toContain(id);
  });

  it("only a verified purchaser can review, once, after completion", async () => {
    const { z, p, customer, id } = await completed();
    const stranger = await signUp();
    expect((await stranger.call("booking.review", { booking_id: id, rating: 5 })).status).toBe(404);
    expect((await p.client.call("booking.review", { booking_id: id, rating: 5 })).status).toBe(404);
    await customer.must("booking.review", { booking_id: id, rating: 4, body: "Careful and punctual." });
    expect((await customer.call("booking.review", { booking_id: id, rating: 1 })).status).toBe(409);
    expect(await serviceSummary(await stranger.ctx(), { category: "cleaning", postcode: z.postcode })).toMatchObject({ providers: 1, rating: 4, reviews: 1 });
    const early = await accepted();
    expect((await early.customer.call("booking.review", { booking_id: early.id, rating: 5 })).status).toBe(409);
  });
});

describe("hourly and quotation bookings", () => {
  it("prices hourly work from the booked duration", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, pricing: "hourly", price: "40" });
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    expect((await customer.call("booking.create", await manual(p.listingId, addressId))).status).toBe(400); // duration required
    expect((await customer.call("booking.create", await manual(p.listingId, addressId, { hours_x2: 1 }))).status).toBe(409); // under the provider's 1-hour minimum
    const { id } = await customer.must("booking.create", await manual(p.listingId, addressId, { hours_x2: 3 }));
    await p.client.must("booking.offer", { offer_id: await pendingOffer(id, p.client.userId), accept: true, available: true });
    expect(await row("SELECT total_pence, commission_pence, entitlement_pence, end_at - start_at AS ms FROM bookings WHERE id = ?", id)).toEqual({ total_pence: 6000, commission_pence: 600, entitlement_pence: 5400, ms: 90 * 60_000 });
  });

  it("quotes need the customer's approval before any payment", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, pricing: "quote" });
    const customer = await signUp();
    const { id } = await customer.must("booking.create", await manual(p.listingId, await addAddress(customer, z.postcode)));
    expect(await status(id)).toBe("quote_requested");
    expect((await p.client.call("booking.offer", { offer_id: await pendingOffer(id, p.client.userId), accept: true, available: true })).status).toBe(409); // a quote is needed, not an acceptance
    expect((await customer.call("booking.pay", { booking_id: id })).status).toBe(409);
    expect((await p.client.call("booking.revision.propose", { booking_id: id, labour_gbp: "100", materials_gbp: "20", available: true })).status).toBe(400); // materials policy undecided
    const first = await p.client.must("booking.revision.propose", { booking_id: id, labour_gbp: "150", note: "Half a day", available: true });
    expect((await p.client.call("booking.revision.respond", { revision_id: first.id, accept: true })).status).toBe(404); // providers cannot approve their own quote
    await customer.must("booking.revision.respond", { revision_id: first.id, accept: false });
    expect(await status(id)).toBe("quote_requested");
    const second = await p.client.must("booking.revision.propose", { booking_id: id, labour_gbp: "100", available: true });
    await customer.must("booking.revision.respond", { revision_id: second.id, accept: true });
    expect(await row("SELECT status, total_pence, commission_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "accepted", total_pence: 10000, commission_pence: 1000 });
    expect((await customer.call("booking.revision.respond", { revision_id: second.id, accept: true })).status).toBe(404); // already answered
    const { url } = await customer.must("booking.pay", { booking_id: id });
    expect(sessionOf(url).amount_total).toBe(10000);
  });

  it("a price increase after payment needs approval, then an extra payment before the provider is paid", async () => {
    const { p, customer, id } = await paid({ price: "50" });
    await p.client.must("booking.progress", { booking_id: id, to: "in_progress" });
    const rev = await p.client.must("booking.revision.propose", { booking_id: id, labour_gbp: "70", note: "Extra room" });
    expect((await row("SELECT total_pence FROM bookings WHERE id = ?", id))!.total_pence).toBe(5000); // unchanged until approved
    await customer.must("booking.revision.respond", { revision_id: rev.id, accept: true });
    expect(await row("SELECT total_pence, commission_pence, paid_pence FROM bookings WHERE id = ?", id)).toEqual({ total_pence: 7000, commission_pence: 700, paid_pence: 5000 });
    await p.client.must("booking.progress", { booking_id: id, to: "completed" });
    await customer.must("booking.confirm", { booking_id: id });
    expect((await row("SELECT transfer_status FROM bookings WHERE id = ?", id))!.transfer_status).toBe("blocked"); // £20 still owed
    const { url } = await customer.must("booking.pay", { booking_id: id });
    expect(sessionOf(url).amount_total).toBe(2000);
    await completeCheckout(url);
    expect(await row("SELECT transfer_status, paid_pence FROM bookings WHERE id = ?", id)).toEqual({ transfer_status: "transferred", paid_pence: 7000 });
    expect(transfersTo(await account(p.client.userId)).reduce((s, t) => s + t.amount, 0)).toBe(6300);
  });

  it("a lower agreed price after payment refunds the difference immediately", async () => {
    const { p, customer, id } = await paid({ price: "50" });
    const rev = await p.client.must("booking.revision.propose", { booking_id: id, labour_gbp: "30", note: "Smaller job than expected" });
    const before = stripeDouble.refunds.length;
    await customer.must("booking.revision.respond", { revision_id: rev.id, accept: true });
    expect(stripeDouble.refunds.slice(before).map((r) => r.amount)).toEqual([2000]);
    expect(await row("SELECT total_pence, commission_pence, entitlement_pence, refunded_pence, payment_status FROM bookings WHERE id = ?", id)).toEqual({ total_pence: 3000, commission_pence: 300, entitlement_pence: 2700, refunded_pence: 2000, payment_status: "partially_refunded" });
  });
});

describe("automatic matching", () => {
  it("asks providers at their own prices, and never anyone above a budget the customer gives", async () => {
    const z = zone();
    const dear = await provider(admin, { areas: z.outward, price: "120" });
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    expect(await customer.must("booking.preview", auto(addressId, { max_price_gbp: "" }))).toEqual({ fixed: [{ price_pence: 12000, providers: 1 }], hourly: [], quotes: 1 });
    // No budget: providers' own prices apply, and the customer sees the confirmed price before paying.
    const open = await customer.must<{ id: string }>("booking.create", auto(addressId, { max_price_gbp: "" }));
    expect(await pendingOffer(open.id, dear.client.userId)).toBeTruthy();
    expect((await row("SELECT max_price_pence FROM bookings WHERE id = ?", open.id))!.max_price_pence).toBeNull();
    expect((await customer.call("booking.create", auto(addressId, { max_price_gbp: "80" }))).status).toBe(409); // nobody within the limit
    const fair = await provider(admin, { areas: z.outward, price: "60" });
    const { id } = await customer.must("booking.create", auto(addressId, { max_price_gbp: "80" }));
    expect(await pendingOffer(id, fair.client.userId)).toBeTruthy();
    expect(await rows("SELECT 1 AS x FROM booking_offers WHERE booking_id = ? AND provider_id = ?", id, dear.client.userId)).toHaveLength(0);
  });

  it("moves to the next provider on decline or expiry, then reports honestly when nobody accepts", async () => {
    const z = zone();
    const a = await provider(admin, { areas: z.outward, price: "40" });
    const b = await provider(admin, { areas: z.outward, price: "45" });
    const customer = await signUp();
    const { id } = await customer.must("booking.create", auto(await addAddress(customer, z.postcode)));
    const offers = await rows("SELECT provider_id, status FROM booking_offers WHERE booking_id = ? ORDER BY rank", id);
    expect(offers.map((o) => o.status)).toEqual(["pending", "queued"]); // scheduled work is offered one provider at a time
    const [first, second] = offers[0].provider_id === a.client.userId ? [a, b] : [b, a];
    const offer1 = (await pendingOffer(id, first.client.userId))!;
    expect((await second.client.call("booking.offer", { offer_id: offer1, accept: true, available: true })).status).toBe(404); // someone else's offer
    await first.client.must("booking.offer", { offer_id: offer1, accept: false });
    const offer2 = (await pendingOffer(id, second.client.userId))!;
    expect(offer2).toBeTruthy();
    expect((await first.client.call("booking.offer", { offer_id: offer1, accept: true, available: true })).status).toBe(409); // declined offers cannot be revived
    await row("UPDATE booking_offers SET expires_at = ? WHERE id = ? RETURNING id", Date.now() - 1000, offer2);
    expect((await second.client.call("booking.offer", { offer_id: offer2, accept: true, available: true })).status).toBe(409); // expired
    await expireStaleBookings(await admin.ctx());
    expect(await status(id)).toBe("unassigned");
    expect((await row("SELECT title FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1", customer.userId))!.title).toBe("No provider available yet");
    // Operations can offer it to a specific eligible provider; the provider still has to accept.
    const ops = await staff("operations");
    const c = await provider(admin, { areas: z.outward, price: "70" });
    const elsewhere = await provider(admin, { areas: zone().outward });
    expect((await ops.call("admin.booking.assign", { booking_id: id, listing_id: elsewhere.listingId, reason: "try" })).status).toBe(400); // out of area
    await ops.must("admin.booking.assign", { booking_id: id, listing_id: c.listingId, reason: "Customer called support" });
    await c.client.must("booking.offer", { offer_id: await pendingOffer(id, c.client.userId), accept: true, available: true });
    expect(await row("SELECT status, provider_id, total_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "accepted", provider_id: c.client.userId, total_pence: 7000 });
  });

  it("instant and emergency work needs a provider who is online, and their own word on availability and arrival", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, price: "30", online: false, urgent: true, urgentPrice: "55" });
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    const asap = { timing: "asap", urgent: true, date: "", time: "" };
    expect((await customer.call("booking.create", auto(addressId, asap))).status).toBe(409); // offline providers get no ASAP work
    await p.client.must("provider.flags", { online: true });
    expect((await customer.call("booking.create", auto(addressId, { ...asap, max_price_gbp: "50" }))).status).toBe(409); // the urgent price is above this limit
    const { id } = await customer.must("booking.create", auto(addressId, asap));
    const offer_id = await pendingOffer(id, p.client.userId);
    expect((await p.client.call("booking.offer", { offer_id, accept: true })).error?.fields).toHaveProperty("available");
    expect((await p.client.call("booking.offer", { offer_id, accept: true, available: true })).error?.fields).toHaveProperty("arrival_minutes");
    expect(await status(id)).toBe("matching"); // nothing is assigned without that confirmation
    const before = Date.now();
    await p.client.must("booking.offer", { offer_id, accept: true, available: true, arrival_minutes: 45 });
    const b = (await row("SELECT status, provider_id, total_pence, urgent, start_at, end_at FROM bookings WHERE id = ?", id))!;
    expect(b).toMatchObject({ status: "accepted", provider_id: p.client.userId, total_pence: 5500, urgent: 1 }); // urgent price applied
    expect(b.start_at).toBeGreaterThanOrEqual(before + 45 * 60_000); // the calendar holds the promised arrival, not the request time
    expect(b.end_at - b.start_at).toBe(60 * 60_000);
  });

  it("when several providers race to accept, exactly one wins", async () => {
    const z = zone();
    const ps = [await provider(admin, { areas: z.outward, urgent: true }), await provider(admin, { areas: z.outward, urgent: true }), await provider(admin, { areas: z.outward, urgent: true })];
    const customer = await signUp();
    const { id } = await customer.must("booking.create", auto(await addAddress(customer, z.postcode), { timing: "asap", urgent: true, date: "", time: "" }));
    const offers = await Promise.all(ps.map((p) => pendingOffer(id, p.client.userId)));
    expect(offers.every(Boolean)).toBe(true); // urgent work is offered to several providers at once
    const results = await Promise.all(ps.map((p, i) => p.client.call("booking.offer", { offer_id: offers[i], accept: true, available: true, arrival_minutes: 30 })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    const winner = ps[results.findIndex((r) => r.ok)];
    expect((await row("SELECT provider_id FROM bookings WHERE id = ?", id))!.provider_id).toBe(winner.client.userId);
    expect(await rows("SELECT status FROM booking_offers WHERE booking_id = ? ORDER BY status", id)).toEqual([{ status: "accepted" }, { status: "withdrawn" }, { status: "withdrawn" }]);
  });

  it("a provider cannot be double-booked, and working hours and time off are respected", async () => {
    const first = await accepted({ price: "50" });
    const other = await signUp();
    const addressId = await addAddress(other, first.z.postcode);
    expect((await other.call("booking.create", await manual(first.p.listingId, addressId))).status).toBe(409); // same time
    expect((await other.call("booking.create", await manual(first.p.listingId, addressId, { time: "10:30" }))).status).toBe(409); // overlaps
    await other.must("booking.create", await manual(first.p.listingId, addressId, { time: "11:00" })); // back-to-back is fine
    await first.p.client.must("provider.availability", { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: "09:00", end: "17:00" })) });
    const day = inDays(8);
    expect((await other.call("booking.create", await manual(first.p.listingId, addressId, { date: day, time: "20:00" }))).status).toBe(409); // outside working hours
    const noon = Date.parse(`${day}T12:00:00Z`);
    await first.p.client.must("provider.block.add", { start_at: noon - 2 * 3_600_000, end_at: noon + 2 * 3_600_000, note: "Dentist" });
    expect((await other.call("booking.create", await manual(first.p.listingId, addressId, { date: day, time: "12:00" }))).status).toBe(409); // blocked time
    await other.must("booking.create", await manual(first.p.listingId, addressId, { date: day, time: "15:30" }));
  });
});

describe("cancellations, refunds and disputes", () => {
  it("cancelling a paid booking refunds the customer in full and frees the provider", async () => {
    const { p, customer, id, session, z } = await paid({ price: "50" });
    const stranger = await signUp();
    expect((await stranger.call("booking.cancel", { booking_id: id, reason: "mischief" })).status).toBe(404);
    await customer.must("booking.cancel", { booking_id: id, reason: "Plans changed" });
    expect(await row("SELECT status, payment_status, refunded_pence, transfer_status FROM bookings WHERE id = ?", id)).toEqual({ status: "cancelled", payment_status: "refunded", refunded_pence: 5000, transfer_status: "none" });
    expect(stripeDouble.intents.get(session.payment_intent!)!.refunded).toBe(5000);
    expect((await p.client.call("booking.progress", { booking_id: id, to: "en_route" })).status).toBe(409);
    const again = await signUp();
    await again.must("booking.create", await manual(p.listingId, await addAddress(again, z.postcode))); // the slot is free again
  });

  it("a customer cannot cancel once work is under way; staff can, with an audit record", async () => {
    const { p, customer, id } = await paid();
    await p.client.must("booking.progress", { booking_id: id, to: "in_progress" });
    expect((await customer.call("booking.cancel", { booking_id: id, reason: "Changed my mind" })).status).toBe(409);
    const support = await staff("support");
    expect((await support.call("admin.booking.cancel", { booking_id: id, reason: "x" })).status).toBe(403);
    const ops = await staff("operations");
    await ops.must("admin.booking.cancel", { booking_id: id, reason: "Provider no-show confirmed by phone" });
    expect(await row("SELECT status, refunded_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "cancelled", refunded_pence: 5000 });
    expect(await row("SELECT actor_id, reason FROM audit_log WHERE action = 'booking.cancel' AND entity_id = ?", id)).toEqual({ actor_id: ops.userId, reason: "Provider no-show confirmed by phone" });
  });

  it("a dispute holds the provider's money until staff resolve it; partial refunds reduce commission and payout", async () => {
    const { p, customer, id } = await completed({ price: "100" });
    const d = await customer.must("booking.dispute", { booking_id: id, reason: "Half the work was not done." });
    expect(await status(id)).toBe("disputed");
    expect((await customer.call("booking.confirm", { booking_id: id })).status).toBe(409);
    expect(await row("SELECT kind, status FROM support_cases WHERE id = ?", d.case_id)).toEqual({ kind: "dispute", status: "open" });
    const ops = await staff("operations");
    expect((await ops.call("admin.booking.resolve", { booking_id: id, outcome: "complete", refund_gbp: "40", reason: "Agreed partial refund" })).status).toBe(403); // refunds are admin-only
    expect((await admin.call("admin.booking.resolve", { booking_id: id, outcome: "complete", refund_gbp: "140", reason: "too much" })).status).toBe(400);
    await admin.must("admin.booking.resolve", { booking_id: id, outcome: "complete", refund_gbp: "40", reason: "Agreed partial refund" });
    expect(await row("SELECT status, total_pence, commission_pence, entitlement_pence, refunded_pence, payment_status FROM bookings WHERE id = ?", id)).toEqual({ status: "completed", total_pence: 6000, commission_pence: 600, entitlement_pence: 5400, refunded_pence: 4000, payment_status: "partially_refunded" });
    expect((await admin.call("admin.booking.confirm", { booking_id: id, reason: "again" })).status).toBe(409); // resolving as complete already settled it
    expect(transfersTo(await account(p.client.userId)).map((t) => t.amount)).toEqual([5400]);
    expect((await row("SELECT status FROM support_cases WHERE id = ?", d.case_id))!.status).toBe("resolved");
  });

  it("admin refunds are idempotent, bounded and reverse the provider's share when already paid out", async () => {
    const { p, customer, id } = await completed({ price: "80" });
    await customer.must("booking.confirm", { booking_id: id });
    const [transfer] = transfersTo(await account(p.client.userId));
    expect(transfer.amount).toBe(7200);
    const refund = { entity_type: "booking", entity_id: id, amount_gbp: "20", reason: "Goodwill for late arrival", idem_key: uniq("refund") };
    const before = stripeDouble.refunds.length;
    await admin.must("admin.refund", refund);
    expect((await admin.must("admin.refund", refund)).duplicate).toBe(true); // double-click / retry
    expect(stripeDouble.refunds.length - before).toBe(1);
    expect(await row("SELECT total_pence, commission_pence, entitlement_pence, refunded_pence FROM bookings WHERE id = ?", id)).toEqual({ total_pence: 6000, commission_pence: 600, entitlement_pence: 5400, refunded_pence: 2000 });
    expect(transfer.reversed).toBe(1800); // the provider returns their 90% share of the refund
    expect((await admin.call("admin.refund", { ...refund, amount_gbp: "70", idem_key: uniq("refund") })).status).toBe(400); // more than remains
    expect((await row("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'booking.refund' AND entity_id = ?", id))!.n).toBe(1);
  });

  it("tips are opt-in, off unless enabled, and go to the provider in full", async () => {
    const { p, customer, id } = await accepted({ price: "50" });
    expect((await customer.call("booking.pay", { booking_id: id, tip_gbp: "5" })).status).toBe(400); // tips not enabled
    await setSetting(admin, "tips_enabled", true);
    const { url } = await customer.must("booking.pay", { booking_id: id, tip_gbp: "5" });
    expect(sessionOf(url).amount_total).toBe(5500);
    await completeCheckout(url);
    await p.client.must("booking.progress", { booking_id: id, to: "in_progress" });
    await p.client.must("booking.progress", { booking_id: id, to: "completed" });
    await customer.must("booking.confirm", { booking_id: id });
    expect(transfersTo(await account(p.client.userId)).reduce((s, t) => s + t.amount, 0)).toBe(5000); // £45 + the £5 tip; commission stays £5
    expect(await row("SELECT commission_pence, tip_pence FROM bookings WHERE id = ?", id)).toEqual({ commission_pence: 500, tip_pence: 500 });
    await setSetting(admin, "tips_enabled", false);
  });

  it("a provider without a payout account holds the transfer until onboarding completes", async () => {
    const { p, customer, id } = await completed({ price: "50", stripe: false });
    await customer.must("booking.confirm", { booking_id: id });
    expect((await row("SELECT transfer_status FROM bookings WHERE id = ?", id))!.transfer_status).toBe("blocked");
    await p.client.must("stripe.onboard");
    const acct = await account(p.client.userId);
    stripeDouble.activateAccount(acct);
    await p.client.must("stripe.refresh");
    await admin.must("admin.booking.retryTransfer", { booking_id: id });
    expect((await row("SELECT transfer_status FROM bookings WHERE id = ?", id))!.transfer_status).toBe("transferred");
    await admin.call("admin.booking.retryTransfer", { booking_id: id });
    expect(transfersTo(acct).map((t) => t.amount)).toEqual([4500]);
  });
});

describe("regressions", () => {
  it("a second review of the same booking refunds real money again, never just the figures", async () => {
    const { customer, id, session } = await paid({ price: "100" });
    const refundedAtStripe = () => stripeDouble.intents.get(session.payment_intent!)!.refunded;
    await customer.must("booking.dispute", { booking_id: id, reason: "Arrived two hours late." });
    await admin.must("admin.booking.resolve", { booking_id: id, outcome: "resume", refund_gbp: "20", reason: "Goodwill for lateness" });
    expect(refundedAtStripe()).toBe(2000);
    expect(await row("SELECT status, total_pence, refunded_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "confirmed", total_pence: 8000, refunded_pence: 2000 });

    await customer.must("booking.dispute", { booking_id: id, reason: "And then left early." });
    await admin.must("admin.booking.resolve", { booking_id: id, outcome: "resume", refund_gbp: "10", reason: "Second goodwill refund" });
    expect(refundedAtStripe()).toBe(3000); // the second refund moved money too
    expect(await row("SELECT status, total_pence, refunded_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "confirmed", total_pence: 7000, refunded_pence: 3000 });
  });

  it("a blank number is rejected rather than read as zero", async () => {
    const p = await provider(admin);
    const res = await p.client.call("provider.block.add", { start_at: "", end_at: Date.now() + 86_400_000 });
    expect(res.status).toBe(422);
    expect(await row("SELECT 1 AS x FROM provider_blocks WHERE provider_id = ?", p.client.userId)).toBeNull();
  });

  it("a setting is only cleared when that is asked for explicitly", async () => {
    await setSetting(admin, "grocery_min_pence", 1500);
    expect((await admin.call("admin.setting.update", { key: "grocery_min_pence", value_gbp: "", reason: "slip of the hand" })).status).toBe(400);
    expect((await row("SELECT value FROM settings WHERE key = 'grocery_min_pence'"))!.value).toBe("1500");
    await admin.must("admin.setting.update", { key: "grocery_min_pence", unset: true, reason: "No minimum for now" });
    expect((await row("SELECT value FROM settings WHERE key = 'grocery_min_pence'"))?.value ?? null).toBeNull();
  });
});

describe("requests nobody is answering", () => {
  it("a request stranded with no live offer is moved on by the scheduled job instead of waiting forever", async () => {
    const z = zone();
    const a = await provider(admin, { areas: z.outward, price: "40" });
    const customer = await signUp();
    const { id } = await customer.must("booking.create", auto(await addAddress(customer, z.postcode)));
    expect(await status(id)).toBe("matching");
    // The state an interrupted request leaves behind: its only offer answered, the booking never moved on.
    await row("UPDATE booking_offers SET status = 'declined', responded_at = ? WHERE id = ? RETURNING id", Date.now(), await pendingOffer(id, a.client.userId));
    expect(await status(id)).toBe("matching");
    await expireStaleBookings(await admin.ctx());
    expect(await status(id)).toBe("unassigned");
    expect((await row("SELECT title FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1", customer.userId))!.title).toBe("No provider available yet");
    await expireStaleBookings(await admin.ctx()); // safe to run again
    expect((await row("SELECT COUNT(*) AS n FROM events WHERE entity_id = ? AND type = 'unassigned'", id))!.n).toBe(1);
  });

  it("the customer can ask us to look again, with an optional fresh budget, only while bookings are open", async () => {
    const z = zone();
    const a = await provider(admin, { areas: z.outward, price: "40" });
    const customer = await signUp();
    const { id } = await customer.must("booking.create", auto(await addAddress(customer, z.postcode)));
    await a.client.must("booking.offer", { offer_id: await pendingOffer(id, a.client.userId), accept: false });
    expect(await status(id)).toBe("unassigned");
    expect((await customer.call("booking.rematch", { booking_id: id, max_price_gbp: "80" })).status).toBe(409); // nobody else is eligible yet
    const b = await provider(admin, { areas: z.outward, price: "70" });
    expect((await (await signUp()).call("booking.rematch", { booking_id: id, max_price_gbp: "80" })).status).toBe(404); // not their booking
    expect((await customer.call("booking.rematch", { booking_id: id, max_price_gbp: "50" })).status).toBe(409); // nobody within a lower budget

    await setSetting(admin, "services_live", false);
    expect((await customer.call("booking.rematch", { booking_id: id, max_price_gbp: "80" })).status).toBe(503); // bookings are closed
    expect(await status(id)).toBe("unassigned");
    await setSetting(admin, "services_live", true);

    await customer.must("booking.rematch", { booking_id: id, max_price_gbp: "80" });
    expect(await status(id)).toBe("matching");
    expect(await pendingOffer(id, b.client.userId)).toBeTruthy();
    expect(await pendingOffer(id, a.client.userId)).toBeUndefined(); // the provider who declined is not asked again
    expect((await customer.call("booking.rematch", { booking_id: id, max_price_gbp: "80" })).status).toBe(409); // already looking
  });
});

describe("limits on what one account can hold", () => {
  it("caps the number of listings a provider can create", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, stripe: false });
    const now = Date.now();
    const filler = Array.from({ length: 99 }, (_, i) => env.DB.prepare("INSERT INTO listings (id, provider_id, category_id, title, description, pricing_type, price_pence, duration_minutes, allow_manual, allow_auto, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(`lst_cap_${p.client.userId}_${i}`, p.client.userId, "cleaning", `Capacity fixture ${i}`, "Fixture", "fixed", 1000, 60, 1, 1, now, now));
    for (let i = 0; i < filler.length; i += 33) await env.DB.batch(filler.slice(i, i + 33));
    const listing = { category_id: "cleaning", title: "One too many", description: "A real description.", pricing_type: "fixed", price_gbp: "45" };
    const refused = await p.client.call("listing.save", listing);
    expect(refused.status).toBe(400);
    expect(refused.error?.message).toContain("up to 100");
    await p.client.must("listing.save", { ...listing, id: p.listingId, title: "Editing still works" }); // existing listings stay editable
    await env.DB.prepare("DELETE FROM listings WHERE id LIKE ?").bind(`lst_cap_${p.client.userId}_%`).run();
    await p.client.must("listing.save", listing);
  });
});

describe("managed marketplace", () => {
  const quoteRequest = (addressId: string, extra: Record<string, unknown> = {}) => ({ category_id: "cleaning", basis: "quote", address_id: addressId, ...scheduled(extra) });
  const propose = (p: { client: Client }, booking_id: string, labour_gbp: string, extra: Record<string, unknown> = {}) => p.client.call("booking.revision.propose", { booking_id, labour_gbp, available: true, ...extra });
  const titles = async (userId: string) => (await rows("SELECT title FROM notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC", userId)).map((n) => n.title as string);

  it("several providers quote, the customer compares them without knowing who they are, chooses one and pays", async () => {
    const z = zone();
    // However they usually charge, any provider approved for the service can quote.
    const a = await provider(admin, { areas: z.outward, name: "Ackroyd Cleaning", pricing: "quote" });
    const b = await provider(admin, { areas: z.outward, name: "Brightwater Ltd", price: "45" });
    const c = await provider(admin, { areas: z.outward, name: "Calloway Homes", pricing: "hourly", price: "20" });
    const customer = await signUp("Casey Customer");
    const addressId = await addAddress(customer, z.postcode);
    expect((await customer.must("booking.preview", quoteRequest(addressId))).quotes).toBe(3);
    const { id } = await customer.must("booking.create", quoteRequest(addressId));
    expect(await status(id)).toBe("quote_requested");
    for (const p of [a, b, c]) expect(await pendingOffer(id, p.client.userId)).toBeTruthy(); // all asked at once

    expect((await a.client.call("booking.revision.propose", { booking_id: id, labour_gbp: "150" })).error?.fields).toHaveProperty("available");
    for (const note of ["Call me on 07700 900456", "ackroyd@example.test", "See www.ackroyd.example"]) expect((await propose(a, id, "150", { note })).status).toBe(400);
    expect((await propose(a, id, "150", { note: "Includes windows", duration_minutes: 240 })).ok).toBe(true);
    expect((await propose(b, id, "120")).ok).toBe(true);
    expect((await propose(await provider(admin, { areas: z.outward }), id, "10")).status).toBe(404); // was never asked

    const view = await getBooking(await customer.ctx(), id);
    expect(view.booking.status).toBe("quoted");
    expect(view.quotes.map((q) => [q.label, q.labour_pence, q.duration_minutes, q.rating])).toEqual([["Provider B", 12000, 60, null], ["Provider A", 15000, 240, null]]);
    expect(view.provider).toBeNull();
    expect(view.listing).toBeNull();
    const seen = JSON.stringify(view);
    for (const secret of ["Ackroyd", "Brightwater", "Calloway", "Pat Provider", "900456", "Trade Yard", a.client.userId, b.client.userId, c.client.userId, a.listingId, b.listingId]) expect(seen).not.toContain(secret);
    expect((await customer.call("message.send", { type: "booking", id, body: "Hello?" })).status).toBe(409); // no conversation until someone has the job

    // A provider sees their own quote, never a competitor's.
    const mine = await getBooking(await a.client.ctx(), id);
    expect(mine.viewer).toBe("offered");
    expect(mine.revisions.map((q) => q.labour_pence)).toEqual([15000]);
    expect(mine.quotes).toEqual([]);
    expect(JSON.stringify(mine)).not.toContain("12000");
    expect((await listProviderJobs(await a.client.ctx())).quoted).toMatchObject([{ booking_id: id, quote_pence: 15000 }]);

    const chosen = view.quotes.find((q) => q.label === "Provider A")!;
    expect((await (await signUp()).call("booking.revision.respond", { revision_id: chosen.id, accept: true })).status).toBe(404);
    await customer.must("booking.revision.respond", { revision_id: chosen.id, accept: true });
    expect(await row("SELECT status, provider_id, total_pence, commission_pence, entitlement_pence, end_at - start_at AS ms FROM bookings WHERE id = ?", id))
      .toEqual({ status: "accepted", provider_id: a.client.userId, total_pence: 15000, commission_pence: 1500, entitlement_pence: 13500, ms: 240 * 60_000 });
    expect((await customer.call("booking.revision.respond", { revision_id: view.quotes[0].id, accept: true })).status).toBe(404); // the others are closed
    expect((await propose(c, id, "90")).status).toBe(404);
    await expect(getBooking(await b.client.ctx(), id)).rejects.toMatchObject({ status: 404 });
    expect(await titles(b.client.userId)).toContain("Another quote was chosen");
    expect(await titles(a.client.userId)).toContain("Quote accepted");

    // Who the trader is, and where they are established, is shown before payment. Their phone number is not.
    const before = await getBooking(await customer.ctx(), id);
    expect(before.booking.paid_pence).toBe(0);
    expect(before.provider).toEqual({ display_name: "Ackroyd Cleaning", legal_name: "Pat Provider", type: "individual", company_number: null, business_address: "1 Trade Yard, Dagenham, RM9 5XX", phone: null, user_id: null });
    expect(JSON.stringify(before)).not.toContain("Brightwater");
    const { url } = await customer.must("booking.pay", { booking_id: id });
    expect(sessionOf(url).amount_total).toBe(15000);
    await completeCheckout(url);
    expect(await status(id)).toBe("confirmed");
  });

  it("withdrawn and declined quotes leave the list, and a provider who has since taken other work can't be chosen", async () => {
    const z = zone();
    const [a, b] = [await provider(admin, { areas: z.outward }), await provider(admin, { areas: z.outward })];
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    const { id } = await customer.must("booking.create", quoteRequest(addressId));
    const quote = async () => (await getBooking(await customer.ctx(), id)).quotes;
    await propose(a, id, "100");
    await propose(b, id, "110");
    await propose(a, id, "95"); // a new quote replaces the last and keeps its letter
    expect((await quote()).map((q) => [q.label, q.labour_pence])).toEqual([["Provider A", 9500], ["Provider B", 11000]]);

    await b.client.must("booking.offer", { offer_id: (await row("SELECT id FROM booking_offers WHERE booking_id = ? AND provider_id = ?", id, b.client.userId))!.id, accept: false });
    expect((await quote()).map((q) => q.label)).toEqual(["Provider A"]);

    // The same time goes to another customer first.
    const rival = await signUp();
    const other = await rival.must("booking.create", quoteRequest(await addAddress(rival, z.postcode)));
    await propose(a, other.id, "60");
    const [taken] = (await getBooking(await rival.ctx(), other.id)).quotes;
    await rival.must("booking.revision.respond", { revision_id: taken.id, accept: true });
    const refused = await customer.call("booking.revision.respond", { revision_id: (await quote())[0].id, accept: true });
    expect(refused.status).toBe(409);
    expect(refused.error?.message).toContain("no longer available");
    expect(await quote()).toEqual([]);
    expect(await status(id)).toBe("unassigned"); // nobody is left, so it goes to our team
    expect(await titles(admin.userId)).toContain("A request needs a provider");
  });

  it("only one quote can ever be accepted, however fast the customer clicks", async () => {
    const z = zone();
    const ps = [await provider(admin, { areas: z.outward }), await provider(admin, { areas: z.outward })];
    const customer = await signUp();
    const { id } = await customer.must("booking.create", quoteRequest(await addAddress(customer, z.postcode)));
    for (const p of ps) await propose(p, id, "100");
    const quotes = (await getBooking(await customer.ctx(), id)).quotes;
    const results = await Promise.all(quotes.map((q) => customer.call("booking.revision.respond", { revision_id: q.id, accept: true })));
    expect(results.filter((x) => x.ok)).toHaveLength(1);
    expect(await rows("SELECT status FROM booking_revisions WHERE booking_id = ? ORDER BY status", id)).toEqual([{ status: "accepted" }, { status: "superseded" }]);
  });

  it("a quotation request nobody can take goes to staff, who allocate a provider outside their usual hours", async () => {
    const z = zone();
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    expect((await customer.call("booking.create", auto(addressId))).status).toBe(409); // nobody to honour a set price
    const { id } = await customer.must("booking.create", quoteRequest(addressId));
    expect(await status(id)).toBe("unassigned");
    const p = await provider(admin, { areas: z.outward, hours: false });
    const ops = await staff("operations");
    expect((await staffCandidates(await ops.ctx(), id)).map((x) => [x.provider_id, x.available])).toEqual([[p.client.userId, false]]);
    expect((await customer.call("admin.booking.assign", { booking_id: id, listing_id: p.listingId, reason: "me" })).ok).toBe(false);
    await ops.must("admin.booking.assign", { booking_id: id, listing_id: p.listingId, reason: "Spoke to them by phone" });
    expect(await row("SELECT status, mode FROM bookings WHERE id = ?", id)).toEqual({ status: "quote_requested", mode: "manual" });
    expect((await ops.call("admin.booking.assign", { booking_id: id, listing_id: p.listingId, reason: "twice" })).status).toBe(409); // still waiting for their answer
    expect((await propose(p, id, "200")).ok).toBe(true);
    const view = await getBooking(await customer.ctx(), id);
    expect(view.quotes).toHaveLength(1);
    expect(JSON.stringify(view)).not.toContain("Spoke to them"); // staff notes name the provider, so customers never get them
    expect((await getBooking(await ops.ctx(), id)).events.some((e) => e.note?.includes("Spoke to them"))).toBe(true);
    await customer.must("booking.revision.respond", { revision_id: view.quotes[0].id, accept: true });
    expect(await status(id)).toBe("accepted");
  });

  it("an as-soon-as-possible quote carries an arrival time and lapses if it isn't accepted", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, urgent: true });
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    const now = { timing: "asap", urgent: true, date: "", time: "" };
    const { id } = await customer.must("booking.create", quoteRequest(addressId, now));
    expect((await propose(p, id, "90")).error?.fields).toHaveProperty("arrival_minutes");
    expect((await propose(p, id, "90", { arrival_minutes: 60 })).ok).toBe(true);
    const [quote] = (await getBooking(await customer.ctx(), id)).quotes;
    expect(quote.arrival_minutes).toBe(60);
    await row("UPDATE booking_revisions SET created_at = ? WHERE id = ? RETURNING id", Date.now() - 13 * 3_600_000, quote.id);
    await expireStaleBookings(await anon().ctx());
    expect((await customer.call("booking.revision.respond", { revision_id: quote.id, accept: true })).status).toBe(404);
    expect(await status(id)).toBe("unassigned");
    expect(await titles(admin.userId)).toContain("Emergency request needs a provider");
  });

  it("a provider with no business address on record takes no work until they add one", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward });
    await row("UPDATE provider_profiles SET business_address = NULL WHERE user_id = ? RETURNING 1 AS x", p.client.userId); // as for providers approved before it was asked for
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    expect(await customer.must("booking.preview", auto(addressId))).toEqual({ fixed: [], hourly: [], quotes: 0 });
    const profile = { display_name: "Pat", phone: "07700 900456", base_postcode: "RM9 5XX", uk_wide: false, areas: z.outward };
    expect((await p.client.call("provider.profile", profile)).error?.fields).toHaveProperty("business_address");
    await p.client.must("provider.profile", { ...profile, business_address: "2 New Road, Dagenham, RM9 5XX" });
    expect((await customer.must("booking.preview", auto(addressId))).quotes).toBe(1);
  });

  it("customers never match with themselves, and public pages carry totals rather than providers", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, name: "Solo Trader", price: "42" });
    expect((await p.client.must("booking.preview", auto(await addAddress(p.client, z.postcode)))).fixed).toEqual([]);
    const summary = await serviceSummary(await (await signUp()).ctx(), { category: "cleaning", postcode: z.postcode });
    expect(summary).toEqual({ providers: 1, fixedFrom: 4200, hourlyFrom: null, rating: null, reviews: 0, areaUnderstood: true });
  });

  it("contact details stay out of booking messages until the job is paid for, and senders aren't named", async () => {
    const { p, customer, id } = await accepted({ name: "Rowan Fixings" });
    const send = (c: Client, body: string) => c.call("message.send", { type: "booking", id, body });
    expect((await send(p.client, "Ring me on 07700 900456 and skip the site")).status).toBe(400);
    expect((await send(customer, "My email is casey@example.test")).status).toBe(400);
    expect((await send(p.client, "I'll arrive at 10:00 and it will be £50")).ok).toBe(true);
    expect((await getThread(await customer.ctx(), "booking", id)).messages[0].sender).toBe("Your provider");
    expect((await getBooking(await p.client.ctx(), id)).customer?.phone).toBeNull();
    await completeCheckout((await customer.must("booking.pay", { booking_id: id })).url);
    expect((await send(customer, "Gate code is on my phone, 07700 900123")).ok).toBe(true);
    expect((await getBooking(await p.client.ctx(), id)).customer?.phone).toBe("07700 900123");
  });
});

describe("stage 2: operations and provider management", () => {
  const asap = (extra: Record<string, unknown> = {}) => ({ timing: "asap", urgent: false, date: "", time: "", description: "Leaking tap in the kitchen.", consent: true, ...extra });
  /** A request nobody could take, waiting for our team. */
  async function unassigned(z: ReturnType<typeof zone>, price = "60") {
    const first = await provider(admin, { areas: z.outward, price });
    const customer = await signUp();
    const { id } = await customer.must<{ id: string }>("booking.create", await manual(first.listingId, await addAddress(customer, z.postcode), { max_price_gbp: "" }));
    await first.client.must("booking.offer", { offer_id: await pendingOffer(id, first.client.userId), accept: false });
    expect(await status(id)).toBe("unassigned");
    return { id, customer, first };
  }

  it("an instant booking with no budget runs from request to settled payout", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, price: "45" });
    const customer = await signUp();
    const { id } = await customer.must<{ id: string }>("booking.create", { category_id: "cleaning", basis: "fixed", max_price_gbp: "", address_id: await addAddress(customer, z.postcode), ...asap() });
    const offer = await pendingOffer(id, p.client.userId);
    expect(offer).toBeTruthy();
    // Availability is confirmed per booking: an instant job also needs an arrival time.
    expect((await p.client.call("booking.offer", { offer_id: offer, accept: true })).status).toBe(400);
    expect((await p.client.call("booking.offer", { offer_id: offer, accept: true, available: true })).status).toBe(400);
    await p.client.must("booking.offer", { offer_id: offer, accept: true, available: true, arrival_minutes: 45 });
    expect(await row("SELECT status, total_pence, commission_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "accepted", total_pence: 4500, commission_pence: 450 });
    await completeCheckout((await customer.must("booking.pay", { booking_id: id })).url);
    expect(await status(id)).toBe("confirmed");
    expect((await row("SELECT title FROM notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", p.client.userId))!.title).toBe("Booking paid");
    for (const to of ["en_route", "in_progress", "completed"]) await p.client.must("booking.progress", { booking_id: id, to });
    await customer.must("booking.confirm", { booking_id: id });
    expect(await row("SELECT status, transfer_status, customer_confirmed_at IS NOT NULL AS confirmed FROM bookings WHERE id = ?", id)).toEqual({ status: "completed", transfer_status: "transferred", confirmed: 1 });
    expect(transfersTo(await account(p.client.userId)).map((t) => t.amount)).toEqual([4050]); // 10% commission kept
  });

  it("staff can contact several providers at once; the first to confirm gets the job", async () => {
    const z = zone();
    const { id } = await unassigned(z);
    const b = await provider(admin, { areas: z.outward, price: "55" });
    const c = await provider(admin, { areas: z.outward, price: "58" });
    const ops = await staff("operations");
    const support = await staff("support");
    expect((await support.call("admin.booking.assign", { booking_id: id, listing_ids: [b.listingId], reason: "x" })).status).toBe(403);
    expect((await ops.call("admin.booking.assign", { booking_id: id, listing_ids: [], reason: "x" })).status).toBe(400);
    const r = await ops.must<{ sent: number }>("admin.booking.assign", { booking_id: id, listing_ids: [b.listingId, c.listingId], reason: "Phoned both" });
    expect(r.sent).toBe(2);
    const [ob, oc] = [await pendingOffer(id, b.client.userId), await pendingOffer(id, c.client.userId)];
    expect(ob && oc).toBeTruthy();
    await c.client.must("booking.offer", { offer_id: oc, accept: true, available: true });
    expect((await b.client.call("booking.offer", { offer_id: ob, accept: true, available: true })).status).toBe(409);
    expect(await row("SELECT provider_id, total_pence FROM bookings WHERE id = ?", id)).toEqual({ provider_id: c.client.userId, total_pence: 5800 });
  });

  it("staff can turn a stuck request into quotes, record a phoned-in quote and publish it anonymously", async () => {
    const z = zone();
    const { id, customer } = await unassigned(z);
    const q1 = await provider(admin, { areas: z.outward, pricing: "quote" });
    const q2 = await provider(admin, { areas: z.outward, pricing: "quote" });
    const ops = await staff("operations");
    const quoteable = (await staffCandidates(await ops.ctx(), id, { basis: "quote" })).map((c) => c.provider_id);
    expect(quoteable).toEqual(expect.arrayContaining([q1.client.userId, q2.client.userId]));
    // Asking for quotes changes the request to a quotation request; each provider still answers for themselves.
    await ops.must("admin.booking.assign", { booking_id: id, listing_ids: [q1.listingId], as_quote: true, reason: "Customer happy to compare quotes" });
    expect(await row("SELECT status, pricing_type, max_price_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "quote_requested", pricing_type: "quote", max_price_pence: null });
    await q1.client.must("booking.revision.propose", { booking_id: id, labour_gbp: "140", available: true, duration_minutes: 120 });

    const record = { booking_id: id, listing_id: q2.listingId, labour_gbp: "120", duration_minutes: 90, note: "Includes parts", reason: "Phone call 14:05" };
    expect((await ops.call("admin.booking.quote", record)).status).toBe(400); // availability not confirmed
    expect((await ops.call("admin.booking.quote", { ...record, available: true, note: "Call me on 07700 900999" })).status).toBe(400); // no contact details
    await ops.must("admin.booking.quote", { ...record, available: true });
    expect((await row("SELECT title FROM notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", q2.client.userId))!.title).toBe("Quote recorded for you");
    expect(await rows("SELECT action FROM audit_log WHERE action = 'booking.quote_recorded' AND entity_id = ?", id)).toHaveLength(1);

    const view = await getBooking(await customer.ctx(), id);
    expect(view.quotes.map((q) => [q.label, q.labour_pence])).toEqual([["Provider B", 12000], ["Provider A", 14000]]);
    const json = JSON.stringify(view);
    for (const p of [q1, q2]) expect(json).not.toContain(p.client.userId);
    expect(view.events.some((e) => e.type === "staff_quote")).toBe(false); // staff notes stay with staff

    // The provider can amend the quote staff recorded, like their own.
    await q2.client.must("booking.revision.propose", { booking_id: id, labour_gbp: "115", available: true, duration_minutes: 90 });
    const chosen = (await getBooking(await customer.ctx(), id)).quotes.find((q) => q.labour_pence === 11500)!;
    await customer.must("booking.revision.respond", { revision_id: chosen.id, accept: true });
    expect(await row("SELECT status, provider_id, total_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "accepted", provider_id: q2.client.userId, total_pence: 11500 });
  });

  it("staff can replace a paid provider before work starts; the customer approves them, never pays more and any saving is refunded", async () => {
    const z = zone();
    const first = await provider(admin, { areas: z.outward, price: "60" });
    const customer = await signUp();
    const { id } = await customer.must<{ id: string }>("booking.create", await manual(first.listingId, await addAddress(customer, z.postcode), { max_price_gbp: "" }));
    await first.client.must("booking.offer", { offer_id: await pendingOffer(id, first.client.userId), accept: true, available: true });
    await completeCheckout((await customer.must("booking.pay", { booking_id: id })).url);
    expect(await status(id)).toBe("confirmed");

    const cheaper = await provider(admin, { areas: z.outward, price: "50" });
    const dearer = await provider(admin, { areas: z.outward, price: "75" });
    const ops = await staff("operations");
    const options = (await staffCandidates(await ops.ctx(), id)).map((c) => c.provider_id);
    expect(options).toContain(cheaper.client.userId);
    expect(options).not.toContain(dearer.client.userId); // dearer than what was paid
    expect(options).not.toContain(first.client.userId);

    const r = await ops.must<{ sent: number }>("admin.booking.release", { booking_id: id, listing_id: cheaper.listingId, reason: "Original provider is ill" });
    expect(r.sent).toBe(1);
    expect(await row("SELECT status, provider_id, max_price_pence, total_pence, paid_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "matching", provider_id: null, max_price_pence: 6000, total_pence: null, paid_pence: 6000 });
    await expect(getBooking(await first.client.ctx(), id)).rejects.toMatchObject({ status: 404 }); // the old provider no longer sees it
    expect((await first.client.call("booking.progress", { booking_id: id, to: "en_route" })).status).toBe(404);

    await cheaper.client.must("booking.offer", { offer_id: await pendingOffer(id, cheaper.client.userId), accept: true, available: true });
    // Nothing goes ahead until the customer approves the new provider.
    expect(await row("SELECT status, provider_id, total_pence, refunded_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "accepted", provider_id: cheaper.client.userId, total_pence: 5000, refunded_pence: 0 });
    expect(await row("SELECT title FROM notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", customer.userId)).toEqual({ title: "Approve your new provider" });
    expect((await cheaper.client.call("booking.progress", { booking_id: id, to: "en_route" })).status).toBe(409);
    expect((await (await signUp()).call("booking.replacement", { booking_id: id, approve: true })).status).toBe(404);
    expect((await ops.call("booking.replacement", { booking_id: id, approve: true })).status).toBe(404); // only the customer decides
    expect(await customer.must("booking.replacement", { booking_id: id, approve: true })).toEqual({ confirmed: true });
    expect(await row("SELECT status, provider_id, total_pence, refunded_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "confirmed", provider_id: cheaper.client.userId, total_pence: 5000, refunded_pence: 1000 });
    expect((await customer.call("booking.replacement", { booking_id: id, approve: true })).status).toBe(409);
    const customerView = await getBooking(await customer.ctx(), id);
    expect(customerView.provider?.display_name).toBeTruthy();
    expect(customerView.events.find((e) => e.type === "provider_released")?.note).toBeNull(); // the reason names the old provider
    expect((await ops.call("admin.booking.release", { booking_id: id, listing_id: "", reason: "again" })).ok).toBe(true);
    expect(await status(id)).toBe("unassigned");

    // The customer can turn a proposed replacement down: it goes back to our team, and the provider is told.
    const third = await provider(admin, { areas: z.outward, price: "45" });
    await ops.must("admin.booking.assign", { booking_id: id, listing_ids: [third.listingId], reason: "Phoned them" });
    await third.client.must("booking.offer", { offer_id: await pendingOffer(id, third.client.userId), accept: true, available: true });
    expect(await customer.must("booking.replacement", { booking_id: id, approve: false })).toEqual({ confirmed: false });
    expect(await row("SELECT status, provider_id, paid_pence, refunded_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "unassigned", provider_id: null, paid_pence: 6000, refunded_pence: 1000 });
    expect(await row("SELECT title FROM notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", third.client.userId)).toEqual({ title: "Booking reassigned" });
    expect((await customer.call("booking.rematch", { booking_id: id, max_price_gbp: "90" })).status).toBe(409); // a paid customer can't raise their own price limit
    expect((await row<{ n: number }>("SELECT COUNT(*) AS n FROM audit_log WHERE entity_id = ? AND action = 'booking.release'", id))!.n).toBe(2); // the customer's choice isn't a staff action
  });

  it("only staff who allocate work or manage providers see a provider's phone and email", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, price: "60" });
    const customer = await signUp();
    const { id } = await customer.must<{ id: string }>("booking.create", await manual(p.listingId, await addAddress(customer, z.postcode), { max_price_gbp: "" }));
    await p.client.must("booking.offer", { offer_id: await pendingOffer(id, p.client.userId), accept: true, available: true });
    const support = await staff("support"), ops = await staff("operations");
    const phone = (await row<{ phone: string }>("SELECT phone FROM provider_profiles WHERE user_id = ?", p.client.userId))!.phone;
    expect((await getBooking(await ops.ctx(), id)).provider?.phone).toBe(phone);
    expect((await getBooking(await support.ctx(), id)).provider?.phone).toBeNull();
    expect((await getBooking(await customer.ctx(), id)).provider?.phone ?? null).toBeNull();
    const find = { category_id: "cleaning", postcode: z.postcode, date: null, time: null };
    const seen = (await staffFindProviders(await support.ctx(), find)).providers.find((x) => x.provider_id === p.client.userId)!;
    expect([seen.phone, seen.email]).toEqual([null, null]);
    expect((await staffFindProviders(await ops.ctx(), find)).providers.find((x) => x.provider_id === p.client.userId)!.phone).toBe(phone);
    const rec = await getUser(await support.ctx(), p.client.userId);
    expect([rec.user.email, rec.user.phone, rec.contactRestricted]).toEqual([null, null, true]);
    expect((await getUser(await ops.ctx(), p.client.userId)).user.email).toBe(p.client.email);
    const email = p.client.email;
    expect((await listUsers(await support.ctx(), { q: email })).items).toHaveLength(0);
    expect((await listUsers(await ops.ctx(), { q: email })).items.map((u) => u.email)).toEqual([email]);
    expect((await getUser(await support.ctx(), customer.userId)).user.email).toBe(customer.email); // customers are unaffected
  });

  it("staff can set up and invite a provider, file their documents and vet them as usual", async () => {
    const support = await staff("support");
    const email = `${uniq("pro")}@example.test`;
    const fields = { type: "company", display_name: `Oak Trades ${uniq()}`, legal_name: "Oak Trades Ltd", company_number: "01234567", phone: "07700 900321", business_address: "2 Mill Lane, Barking, IG11 7XX", base_postcode: "IG11 7XX", uk_wide: false, areas: "IG11", category_ids: ["cleaning"] };
    expect((await support.call("admin.provider.create", { ...fields, email, name: "Robin Oak", reason: "Applied by phone" })).status).toBe(403); // support staff don't vet applications
    expect((await admin.call("admin.provider.create", { ...fields, email, name: "Robin Oak", reason: "Applied by phone", areas: "" })).status).toBe(400);
    expect(await row("SELECT 1 AS x FROM users WHERE email = ?", email)).toBeNull(); // a rejected application leaves no account behind
    const made = await admin.must<{ user_id: string; invited: boolean; reason: string | null }>("admin.provider.create", { ...fields, email, name: "Robin Oak", reason: "Applied by phone" });
    expect(made.invited).toBe(false); // email isn't configured here, and that is reported, not hidden
    expect(made.reason).toMatch(/isn't configured/);
    expect(await row("SELECT status FROM provider_profiles WHERE user_id = ?", made.user_id)).toEqual({ status: "pending" });
    expect((await admin.call("admin.provider.create", { ...fields, email, name: "Robin Oak", reason: "again" })).status).toBe(409);
    expect((await admin.call("admin.provider.invite", { user_id: made.user_id })).status).toBe(503);
    expect((await anon().call("auth.login", { email, password: "invited" })).ok).toBe(false); // no usable password until they choose one

    const key = await upload(admin, "document", PDF, "insurance.pdf", "application/pdf");
    const doc = await admin.must<{ id: string }>("admin.document.add", { user_id: made.user_id, kind: "insurance", upload_key: key, expires_on: inDays(200), note: "Emailed to support" });
    expect(await row("SELECT d.status, u.user_id FROM documents d JOIN uploads u ON u.key = d.upload_key WHERE d.id = ?", doc.id)).toEqual({ status: "submitted", user_id: made.user_id });
    await admin.must("admin.document.review", { id: doc.id, status: "accepted", note: "Policy checked with insurer" });
    await admin.must("admin.provider.review", { user_id: made.user_id, action: "approve", reason: "Vetted" });
    await admin.must("admin.provider.review", { user_id: made.user_id, action: "suspend", reason: "Insurance lapsed" });
    expect(await row("SELECT status FROM provider_profiles WHERE user_id = ?", made.user_id)).toEqual({ status: "suspended" });
    expect((await rows<{ action: string }>("SELECT action FROM audit_log WHERE entity_id = ? ORDER BY created_at, rowid", made.user_id)).map((a) => a.action)).toEqual(["provider.create", "document.add", "document.review", "provider.approve", "provider.suspend"]);
  });

  it("the provider finder lists who covers an area and is free, with contact details, for staff only", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, price: "65" });
    const ops = await staff("operations");
    const found = await staffFindProviders(await ops.ctx(), { category_id: "cleaning", postcode: z.postcode, date: null, time: null });
    const me = found.providers.find((x) => x.provider_id === p.client.userId)!;
    expect(me).toMatchObject({ phone: "07700 900456", available: true });
    expect(me.listings.map((l) => l.price_pence)).toEqual([6500]);
    // Someone already booked at that time isn't offered as free.
    const customer = await signUp();
    const { id } = await customer.must<{ id: string }>("booking.create", await manual(p.listingId, await addAddress(customer, z.postcode), { max_price_gbp: "" }));
    await p.client.must("booking.offer", { offer_id: await pendingOffer(id, p.client.userId), accept: true, available: true });
    const later = await staffFindProviders(await ops.ctx(), { category_id: "cleaning", postcode: z.postcode, date: tomorrow(), time: "10:00" });
    expect(later.providers.some((x) => x.provider_id === p.client.userId)).toBe(false);
    await expect(staffFindProviders(await customer.ctx(), { category_id: "cleaning", postcode: z.postcode, date: null, time: null })).rejects.toMatchObject({ status: 403 });
  });

  it("the operations overview counts real requests and lists those needing intervention", async () => {
    const z = zone();
    const { id } = await unassigned(z);
    const o = await overview(await admin.ctx());
    expect(o.queue.some((b) => b.id === id)).toBe(true);
    expect(o.counts.bookings_unassigned).toBeGreaterThan(0);
    const list = await staffListBookings(await admin.ctx(), { status: "open" });
    expect(list.items.some((b) => b.id === id)).toBe(true);
  });
});
