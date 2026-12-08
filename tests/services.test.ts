import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { expireStaleBookings, getBooking, listProviderJobs } from "../app/.server/bookings";
import { getPublicListing, searchListings } from "../app/.server/providers";
import { stripeDouble } from "./stripe-double";
import { type Client, type ProviderOpts, addAddress, completeCheckout, inDays, openServices, provider, row, rows, setSetting, signUp, staff, tomorrow, uniq, zone } from "./helpers";

let admin: Client;
beforeAll(async () => {
  admin = await staff("admin");
});

const scheduled = (extra: Record<string, unknown> = {}) => ({ timing: "scheduled", urgent: false, date: tomorrow(), time: "10:00", description: "Please bring your own equipment.", consent: true, ...extra });
const manual = (listingId: string, addressId: string, extra: Record<string, unknown> = {}) => ({ mode: "manual", listing_id: listingId, address_id: addressId, ...scheduled(extra) });
const auto = (addressId: string, extra: Record<string, unknown> = {}) => ({ mode: "auto", category_id: "cleaning", basis: "fixed", max_price_gbp: "80", address_id: addressId, ...scheduled(extra) });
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
  const { id } = await customer.must("booking.create", manual(p.listingId, addressId, bookingExtra));
  await p.client.must("booking.offer", { offer_id: await pendingOffer(id, p.client.userId), accept: true });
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
    const listing = { title: "Home clean", description: "Thorough clean", pricing_type: "fixed", price_gbp: "45", allow_manual: true, allow_auto: true };
    expect((await applicant.call("listing.save", { ...listing, category_id: "cleaning" })).status).toBe(403);
    await applicant.must("provider.apply", { type: "individual", display_name: "Sparkle", legal_name: "New Provider", phone: "07700 900111", base_postcode: "RM9 5XX", uk_wide: false, areas: "RM", category_ids: ["cleaning", "gas"] });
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
    expect((await customer.call("booking.create", manual(p.listingId, await addAddress(customer, z.postcode)))).status).toBe(409);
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
    expect(await getPublicListing(ctx, p.listingId)).toBeNull();
  });
});

describe("fixed-price booking, end to end", () => {
  it("request → accept → pay → progress → confirm → provider transfer, with 10% commission", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, price: "50" });
    const customer = await signUp("Casey Customer");
    const addressId = await addAddress(customer, z.postcode);
    expect((await customer.call("booking.create", manual(p.listingId, addressId, { consent: false }))).status).toBe(400);
    const { id } = await customer.must("booking.create", manual(p.listingId, addressId));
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
    await p.client.must("booking.offer", { offer_id: offered.myOffer!.id, accept: true });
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
    const { p, customer, id } = await completed();
    const stranger = await signUp();
    expect((await stranger.call("booking.review", { booking_id: id, rating: 5 })).status).toBe(404);
    expect((await p.client.call("booking.review", { booking_id: id, rating: 5 })).status).toBe(404);
    await customer.must("booking.review", { booking_id: id, rating: 4, body: "Careful and punctual." });
    expect((await customer.call("booking.review", { booking_id: id, rating: 1 })).status).toBe(409);
    const listing = await getPublicListing(await stranger.ctx(), p.listingId);
    expect(listing).toMatchObject({ rating: 4, review_count: 1 });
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
    expect((await customer.call("booking.create", manual(p.listingId, addressId))).status).toBe(400); // duration required
    expect((await customer.call("booking.create", manual(p.listingId, addressId, { hours_x2: 1 }))).status).toBe(409); // under the provider's 1-hour minimum
    const { id } = await customer.must("booking.create", manual(p.listingId, addressId, { hours_x2: 3 }));
    await p.client.must("booking.offer", { offer_id: await pendingOffer(id, p.client.userId), accept: true });
    expect(await row("SELECT total_pence, commission_pence, entitlement_pence, end_at - start_at AS ms FROM bookings WHERE id = ?", id)).toEqual({ total_pence: 6000, commission_pence: 600, entitlement_pence: 5400, ms: 90 * 60_000 });
  });

  it("quotes need the customer's approval before any payment", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, pricing: "quote" });
    const customer = await signUp();
    const { id } = await customer.must("booking.create", manual(p.listingId, await addAddress(customer, z.postcode)));
    await p.client.must("booking.offer", { offer_id: await pendingOffer(id, p.client.userId), accept: true });
    expect(await status(id)).toBe("quote_requested");
    expect((await customer.call("booking.pay", { booking_id: id })).status).toBe(409);
    expect((await p.client.call("booking.revision.propose", { booking_id: id, labour_gbp: "100", materials_gbp: "20" })).status).toBe(400); // materials policy undecided
    const first = await p.client.must("booking.revision.propose", { booking_id: id, labour_gbp: "150", note: "Half a day" });
    expect((await p.client.call("booking.revision.respond", { revision_id: first.id, accept: true })).status).toBe(404); // providers cannot approve their own quote
    await customer.must("booking.revision.respond", { revision_id: first.id, accept: false });
    expect(await status(id)).toBe("quote_requested");
    const second = await p.client.must("booking.revision.propose", { booking_id: id, labour_gbp: "100" });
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
  it("never assigns above the customer's agreed price", async () => {
    const z = zone();
    const dear = await provider(admin, { areas: z.outward, price: "120" });
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    expect(await customer.must("booking.preview", auto(addressId, { max_price_gbp: "" }))).toEqual({ eligible: 1, minPricePence: 12000, maxPricePence: 12000 });
    expect((await customer.call("booking.create", auto(addressId, { max_price_gbp: "" }))).status).toBe(400); // consent to a ceiling is required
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
    expect((await second.client.call("booking.offer", { offer_id: offer1, accept: true })).status).toBe(404); // someone else's offer
    await first.client.must("booking.offer", { offer_id: offer1, accept: false });
    const offer2 = (await pendingOffer(id, second.client.userId))!;
    expect(offer2).toBeTruthy();
    expect((await first.client.call("booking.offer", { offer_id: offer1, accept: true })).status).toBe(409); // declined offers cannot be revived
    await row("UPDATE booking_offers SET expires_at = ? WHERE id = ? RETURNING id", Date.now() - 1000, offer2);
    expect((await second.client.call("booking.offer", { offer_id: offer2, accept: true })).status).toBe(409); // expired
    await expireStaleBookings(await admin.ctx());
    expect(await status(id)).toBe("unassigned");
    expect((await row("SELECT title FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1", customer.userId))!.title).toBe("No provider available yet");
    // Operations can offer it to a specific eligible provider; the provider still has to accept.
    const ops = await staff("operations");
    const c = await provider(admin, { areas: z.outward, price: "70" });
    const elsewhere = await provider(admin, { areas: zone().outward });
    expect((await ops.call("admin.booking.assign", { booking_id: id, listing_id: elsewhere.listingId, reason: "try" })).status).toBe(400); // out of area
    await ops.must("admin.booking.assign", { booking_id: id, listing_id: c.listingId, reason: "Customer called support" });
    await c.client.must("booking.offer", { offer_id: await pendingOffer(id, c.client.userId), accept: true });
    expect(await row("SELECT status, provider_id, total_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "accepted", provider_id: c.client.userId, total_pence: 7000 });
  });

  it("auto-accept assigns instantly; ASAP needs the provider to be online and urgent-enabled", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, price: "30", online: false, urgent: true, urgentPrice: "55", autoAccept: true });
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    const asap = { timing: "asap", urgent: true, date: "", time: "" };
    expect((await customer.call("booking.create", auto(addressId, asap))).status).toBe(409); // offline providers get no ASAP work
    await p.client.must("provider.flags", { online: true });
    expect((await customer.call("booking.create", auto(addressId, { ...asap, max_price_gbp: "50" }))).status).toBe(409); // the urgent price is above this limit
    const { id } = await customer.must("booking.create", auto(addressId, asap));
    expect(await row("SELECT status, provider_id, total_pence, urgent FROM bookings WHERE id = ?", id)).toEqual({ status: "accepted", provider_id: p.client.userId, total_pence: 5500, urgent: 1 }); // urgent price applied
  });

  it("when several providers race to accept, exactly one wins", async () => {
    const z = zone();
    const ps = [await provider(admin, { areas: z.outward, urgent: true }), await provider(admin, { areas: z.outward, urgent: true }), await provider(admin, { areas: z.outward, urgent: true })];
    const customer = await signUp();
    const { id } = await customer.must("booking.create", auto(await addAddress(customer, z.postcode), { timing: "asap", urgent: true, date: "", time: "" }));
    const offers = await Promise.all(ps.map((p) => pendingOffer(id, p.client.userId)));
    expect(offers.every(Boolean)).toBe(true); // urgent work is offered to several providers at once
    const results = await Promise.all(ps.map((p, i) => p.client.call("booking.offer", { offer_id: offers[i], accept: true })));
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
    expect((await other.call("booking.create", manual(first.p.listingId, addressId))).status).toBe(409); // same time
    expect((await other.call("booking.create", manual(first.p.listingId, addressId, { time: "10:30" }))).status).toBe(409); // overlaps
    await other.must("booking.create", manual(first.p.listingId, addressId, { time: "11:00" })); // back-to-back is fine
    await first.p.client.must("provider.availability", { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: "09:00", end: "17:00" })) });
    const day = inDays(8);
    expect((await other.call("booking.create", manual(first.p.listingId, addressId, { date: day, time: "20:00" }))).status).toBe(409); // outside working hours
    const noon = Date.parse(`${day}T12:00:00Z`);
    await first.p.client.must("provider.block.add", { start_at: noon - 2 * 3_600_000, end_at: noon + 2 * 3_600_000, note: "Dentist" });
    expect((await other.call("booking.create", manual(first.p.listingId, addressId, { date: day, time: "12:00" }))).status).toBe(409); // blocked time
    await other.must("booking.create", manual(first.p.listingId, addressId, { date: day, time: "15:30" }));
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
    await again.must("booking.create", manual(p.listingId, await addAddress(again, z.postcode))); // the slot is free again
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

  it("the customer can ask us to look again, with fresh price consent, only while bookings are open", async () => {
    const z = zone();
    const a = await provider(admin, { areas: z.outward, price: "40" });
    const customer = await signUp();
    const { id } = await customer.must("booking.create", auto(await addAddress(customer, z.postcode)));
    await a.client.must("booking.offer", { offer_id: await pendingOffer(id, a.client.userId), accept: false });
    expect(await status(id)).toBe("unassigned");
    expect((await customer.call("booking.rematch", { booking_id: id, max_price_gbp: "80" })).status).toBe(409); // nobody else is eligible yet
    const b = await provider(admin, { areas: z.outward, price: "70" });
    expect((await (await signUp()).call("booking.rematch", { booking_id: id, max_price_gbp: "80" })).status).toBe(404); // not their booking
    expect((await customer.call("booking.rematch", { booking_id: id })).status).toBe(400); // the price limit must be agreed afresh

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
    const listing = { category_id: "cleaning", title: "One too many", description: "A real description.", pricing_type: "fixed", price_gbp: "45", allow_manual: true, allow_auto: true };
    const refused = await p.client.call("listing.save", listing);
    expect(refused.status).toBe(400);
    expect(refused.error?.message).toContain("up to 100");
    await p.client.must("listing.save", { ...listing, id: p.listingId, title: "Editing still works" }); // existing listings stay editable
    await env.DB.prepare("DELETE FROM listings WHERE id LIKE ?").bind(`lst_cap_${p.client.userId}_%`).run();
    await p.client.must("listing.save", listing);
  });
});
