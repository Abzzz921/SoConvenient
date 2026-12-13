// Service bookings: one workflow covering instant, scheduled, emergency and quotation requests. Customers ask for a
// service; SoConvenient matches a provider (or staff allocate one), and the customer is told who it is only once that
// provider has confirmed the job, before paying. Fulfilment status and payment status are tracked separately.
// Every transition is a guarded UPDATE so concurrent requests cannot double-book or double-assign.
import { hourlyLabour, serviceSplit } from "~/shared/pricing";
import { containsContact, gbp, londonToMs, parseMinutes } from "~/shared/format";
import { AppError, alertStaff, audit, all, auditStmt, bad, can, conflict, eventStmt, like, newId, newRef, notFound, notifyStmt, one, page, rateLimit, run, stmt, unavailable, type Ctx, requireCap } from "./core";
import { createCheckout, netSplit, refundEntity, settleBooking } from "./payments";
import { ACTIVE_BOOKING_STATUSES, MAX_AHEAD_MS, MIN_LEAD_MS, findCandidates, lookupPostcode, type Candidate, type MatchRequest } from "./providers";
import { getSettings, servicesReadiness, type Settings } from "./settings";

export interface BookingRow {
  id: string; ref: string; customer_id: string; category_id: string; listing_id: string | null; provider_id: string | null;
  mode: "manual" | "auto"; timing: "asap" | "scheduled"; urgent: number; start_at: number; end_at: number; hours_x2: number | null; max_price_pence: number | null;
  addr_line1: string; addr_line2: string | null; addr_city: string; addr_postcode: string; addr_outward: string; addr_lat: number | null; addr_lng: number | null; addr_notes: string | null;
  description: string; pricing_type: "fixed" | "hourly" | "quote" | null; unit_price_pence: number | null; labour_pence: number | null; materials_pence: number;
  total_pence: number | null; commission_pence: number | null; entitlement_pence: number | null; tip_pence: number; paid_pence: number; refunded_pence: number;
  status: string; payment_status: string; transfer_status: string; transfer_hold_reason: string | null; status_before_dispute: string | null; cancel_reason: string | null; cancelled_by: string | null;
  created_at: number; accepted_at: number | null; started_at: number | null; completed_at: number | null; customer_confirmed_at: number | null;
}

const getRow = (ctx: Ctx, id: string) => one<BookingRow>(ctx.db, "SELECT * FROM bookings WHERE id = ?", id);
export const bookingDue = (b: Pick<BookingRow, "total_pence" | "paid_pence" | "refunded_pence">) =>
  Math.max(0, (b.total_pence ?? 0) - (b.paid_pence - Math.min(b.refunded_pence, b.paid_pence)));
/** As-soon-as-possible work is always matched from the present moment, however long ago it was requested. */
const matchRequest = (ctx: Ctx, b: BookingRow): MatchRequest => ({ outward: b.addr_outward, lat: b.addr_lat, lng: b.addr_lng, startAt: b.timing === "asap" ? ctx.now : b.start_at, timing: b.timing, urgent: b.urgent === 1, hoursX2: b.hours_x2 });

/** Request states in which a provider can still be found. */
const OPEN_STATUSES = ["matching", "quote_requested", "quoted", "unassigned"];
const isOpen = (b: BookingRow) => b.provider_id == null && OPEN_STATUSES.includes(b.status);
/** How many providers may be asked at once for a quote or an emergency. */
const MOST_AT_ONCE = 5;

// Creation -------------------------------------------------------------------
type Basis = "fixed" | "hourly" | "quote";
export interface CreateBookingInput {
  category_id: string; basis: Basis | null; max_price_pence: number | null;
  timing: "asap" | "scheduled"; urgent: boolean; date: string | null; time: string | null; hours_x2: number | null;
  address_id: string; description: string; photo_keys: string[]; consent: boolean;
}

/** Resolve the service, address and requested start without writing anything. */
async function resolveRequest(ctx: Ctx, input: CreateBookingInput) {
  const user = ctx.user!;
  const address = await one<{ line1: string; line2: string | null; city: string; postcode: string; outward: string; lat: number | null; lng: number | null; notes: string | null }>(
    ctx.db, "SELECT line1, line2, city, postcode, outward, lat, lng, notes FROM addresses WHERE id = ? AND user_id = ? AND deleted_at IS NULL", input.address_id, user.id);
  if (!address) throw bad("Choose an address for the job.", { address_id: "Choose an address." });
  const category = await one<{ id: string; name: string; open: number }>(
    ctx.db,
    `SELECT c.id, c.name, (c.bookings_enabled = 1 AND (pc.id IS NULL OR pc.bookings_enabled = 1)) AS open FROM categories c LEFT JOIN categories pc ON pc.id = c.parent_id
     WHERE c.id = ? AND c.kind = 'service' AND c.active = 1 AND (pc.id IS NULL OR pc.active = 1)`, input.category_id);
  if (!category) throw notFound("That service isn't available.");
  if (!category.open) throw conflict("Bookings for this service aren't open at the moment.");
  const timing = input.urgent ? "asap" : input.timing;
  let startAt = ctx.now;
  if (timing === "scheduled") {
    const minutes = input.time ? parseMinutes(input.time) : null;
    const ms = input.date && minutes != null ? londonToMs(input.date, minutes) : null;
    if (ms == null) throw bad("Choose a date and time.", { date: "Choose a date and time." });
    if (ms < ctx.now + MIN_LEAD_MS) throw bad("Scheduled bookings must start at least 30 minutes from now. Choose an instant booking for sooner.", { time: "Too soon." });
    if (ms > ctx.now + MAX_AHEAD_MS) throw bad("Bookings can be scheduled up to 120 days ahead.", { date: "Too far ahead." });
    startAt = ms;
  }
  const hoursX2 = input.hours_x2 && input.hours_x2 >= 1 && input.hours_x2 <= 48 ? input.hours_x2 : null;
  const match = (basis: Basis, maxPricePence: number | null) => findCandidates(
    ctx, { outward: address.outward, lat: address.lat, lng: address.lng, startAt, timing, urgent: input.urgent, hoursX2: basis === "hourly" ? hoursX2 : null },
    { categoryId: category.id, basis, maxPricePence, excludeProviders: [user.id] });
  return { address, category, timing, startAt, hoursX2, match } as const;
}

/** Up to four price points, each with how many eligible providers would do the job at or below it. */
function priceOptions(candidates: Candidate[]) {
  const prices = [...new Set(candidates.map((c) => c.unit_price_pence!))].sort((a, b) => a - b);
  const steps = prices.length <= 4 ? prices : [0, 1, 2, 3].map((i) => prices[Math.round((i * (prices.length - 1)) / 3)]);
  return steps.map((price_pence) => ({ price_pence, providers: candidates.filter((c) => c.unit_price_pence! <= price_pence).length }));
}

/** Live preview used by the booking form: real prices and how many providers are eligible right now, never who they are. */
export async function previewMatch(ctx: Ctx, input: CreateBookingInput) {
  const r = await resolveRequest(ctx, input);
  const [fixed, hourly, quote] = await Promise.all([r.match("fixed", null), r.hoursX2 ? r.match("hourly", null) : [], r.match("quote", null)]);
  return { fixed: priceOptions(fixed), hourly: priceOptions(hourly), quotes: quote.length };
}

export async function createBooking(ctx: Ctx, input: CreateBookingInput) {
  const user = ctx.user!;
  const settings = await getSettings(ctx.db);
  if (!servicesReadiness(ctx.env, settings).ok) throw unavailable("Service bookings aren't open yet.");
  if (!input.consent) throw bad("Please confirm you agree to the price and booking terms shown.", { consent: "Required." });
  const basis = input.basis;
  if (!basis) throw bad("Choose how you'd like to be charged.", { basis: "Required." });
  if (basis === "hourly" && !input.hours_x2) throw bad("Choose how many hours you need.", { hours_x2: "Choose a duration." });
  const quoting = basis === "quote";
  // Providers set their own prices. A budget is optional: when given, nobody above it is asked. Either way the customer
  // sees the confirmed provider's price before anything is charged.
  await rateLimit(ctx, `booking:${user.id}`, 20, 3600);
  const r = await resolveRequest(ctx, input);
  const candidates = await r.match(basis, quoting ? null : input.max_price_pence);
  const found = candidates.length > 0;
  // A quotation request has no agreed price to honour, so our team can still arrange it by hand.
  if (!found && !quoting) throw conflict(`No approved provider is available for this at that time${input.max_price_pence ? " within your budget" : ""}. Try a different time${input.max_price_pence ? " or budget" : ""}, or ask for quotes and our team will help arrange it.`);
  const id = newId("bkg");
  const ref = newRef("SB");
  await ctx.db.batch([
    stmt(ctx.db,
      `INSERT INTO bookings (id, ref, customer_id, category_id, mode, timing, urgent, start_at, end_at, hours_x2, max_price_pence,
        addr_line1, addr_line2, addr_city, addr_postcode, addr_outward, addr_lat, addr_lng, addr_notes, description, pricing_type, status, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, ref, user.id, r.category.id, found ? "auto" : "manual", r.timing, input.urgent ? 1 : 0, r.startAt, candidates[0]?.end_at ?? r.startAt + 3_600_000, basis === "hourly" ? r.hoursX2 : null,
      quoting ? null : input.max_price_pence,
      r.address.line1, r.address.line2, r.address.city, r.address.postcode, r.address.outward, r.address.lat, r.address.lng, r.address.notes, input.description, basis,
      !found ? "unassigned" : quoting ? "quote_requested" : "matching", ctx.now),
    ...candidates.slice(0, 10).map((c, i) =>
      stmt(ctx.db, "INSERT INTO booking_offers (id, booking_id, provider_id, listing_id, rank, unit_price_pence, status) VALUES (?,?,?,?,?,?,'queued')", newId("off"), id, c.provider_id, c.listing_id, i, c.unit_price_pence)),
    ...input.photo_keys.slice(0, 6).map((key) =>
      stmt(ctx.db, "UPDATE uploads SET entity_type = 'booking', entity_id = ? WHERE key = ? AND user_id = ? AND purpose = 'booking_photo' AND entity_id IS NULL", id, key, user.id)),
    eventStmt(ctx, "booking", id, "requested"),
  ]);
  if (found) await advanceOffers(ctx, id);
  else await alertUnassigned(ctx, { id, ref, urgent: input.urgent ? 1 : 0, addr_outward: r.address.outward });
  return { id };
}

// Offers -----------------------------------------------------------------------
interface OfferRow { id: string; booking_id: string; provider_id: string; listing_id: string; status: string; expires_at: number | null; source: "auto" | "staff" }

/** An offer waiting for an answer, or a quote the customer can still accept. Takes the current time once. */
const LIVE_OFFER = `((o.status = 'pending' AND o.expires_at > ?) OR (o.status = 'accepted' AND EXISTS
  (SELECT 1 FROM booking_revisions r WHERE r.booking_id = o.booking_id AND r.provider_id = o.provider_id AND r.kind = 'quote' AND r.status = 'proposed')))`;

/** Send one queued offer. Eligibility is checked again first: approvals, availability and calendars may have changed. */
async function sendOffer(ctx: Ctx, b: BookingRow, offer: OfferRow, settings: Settings): Promise<void> {
  const quoting = b.pricing_type === "quote";
  const asap = b.timing === "asap";
  const [cand] = await findCandidates(ctx, matchRequest(ctx, b), { listingId: offer.listing_id, basis: b.pricing_type, maxPricePence: b.max_price_pence, anyHours: offer.source === "staff" });
  if (!cand) {
    await run(ctx.db, "UPDATE booking_offers SET status = 'withdrawn', responded_at = ? WHERE id = ? AND status = 'queued'", ctx.now, offer.id);
    return;
  }
  const ttl = (quoting && !asap ? settings.quote_ttl_minutes : quoting || !asap ? settings.offer_ttl_minutes : settings.urgent_offer_ttl_minutes) ?? 15;
  const expires = asap ? ctx.now + ttl * 60_000 : Math.min(ctx.now + ttl * 60_000, b.start_at);
  const activated = await run(ctx.db, "UPDATE booking_offers SET status = 'pending', offered_at = ?, expires_at = ?, responded_at = NULL, unit_price_pence = ? WHERE id = ? AND status = 'queued'", ctx.now, expires, cand.unit_price_pence, offer.id);
  if (!activated) return;
  const what = quoting ? "quote request" : "job offer";
  await notifyStmt(ctx, offer.provider_id, b.urgent ? `Emergency ${what}` : `New ${what}`, `A customer in ${b.addr_outward} needs help with ${cand.title}. ${quoting ? "Send your price" : "Confirm you're available"} before it expires.`, `/provider/jobs/${b.id}`).run();
}

/** Keep enough live offers out for this kind of request, and hand it to our team when nobody is left to ask. */
export async function advanceOffers(ctx: Ctx, bookingId: string): Promise<void> {
  const settings = await getSettings(ctx.db);
  for (let guard = 0; guard < 30; guard++) {
    const b = await getRow(ctx, bookingId);
    if (!b || !isOpen(b) || b.status === "unassigned") return;
    const quoting = b.pricing_type === "quote";
    const live = (await one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM booking_offers o WHERE o.booking_id = ? AND ${LIVE_OFFER}`, bookingId, ctx.now))?.n ?? 0;
    // Speed matters most for emergencies, so they go to several providers at once and the first to confirm gets the job.
    // Standard scheduled work is offered to one provider at a time, best match first.
    const target = quoting || b.urgent ? MOST_AT_ONCE : b.timing === "asap" ? 3 : 1;
    const next = live >= target ? null : await one<OfferRow>(ctx.db, "SELECT * FROM booking_offers WHERE booking_id = ? AND status = 'queued' ORDER BY rank LIMIT 1", bookingId);
    if (next) {
      await sendOffer(ctx, b, next, settings);
      continue;
    }
    if (quoting) await refreshQuoteStatus(ctx, b);
    else if (live === 0) await markUnassigned(ctx, b);
    return;
  }
}

async function refreshQuoteStatus(ctx: Ctx, b: BookingRow): Promise<void> {
  const n = await one<{ quotes: number; open: number }>(
    ctx.db,
    `SELECT (SELECT COUNT(*) FROM booking_revisions WHERE booking_id = ?1 AND kind = 'quote' AND status = 'proposed') AS quotes,
      (SELECT COUNT(*) FROM booking_offers WHERE booking_id = ?1 AND status IN ('queued','pending','accepted')) AS open`, b.id);
  if (!n?.quotes && !n?.open) return markUnassigned(ctx, b);
  await run(ctx.db, "UPDATE bookings SET status = ? WHERE id = ? AND provider_id IS NULL AND status IN ('quote_requested','quoted')", n.quotes ? "quoted" : "quote_requested", b.id);
}

const alertUnassigned = (ctx: Ctx, b: Pick<BookingRow, "id" | "ref" | "urgent" | "addr_outward">) =>
  alertStaff(ctx, "bookings.manage", b.urgent ? "Emergency request needs a provider" : "A request needs a provider", `Booking ${b.ref} in ${b.addr_outward} is waiting to be allocated.`, `/admin/bookings/${b.id}`);

/** Nobody is left to ask: our team takes over, and the customer is told so. */
async function markUnassigned(ctx: Ctx, b: BookingRow): Promise<void> {
  const changed = await run(ctx.db, "UPDATE bookings SET status = 'unassigned' WHERE id = ? AND provider_id IS NULL AND status IN ('matching','quote_requested','quoted')", b.id);
  if (!changed) return;
  await ctx.db.batch([
    eventStmt(ctx, "booking", b.id, "unassigned", null, null),
    notifyStmt(ctx, b.customer_id, "No provider available yet", `Nobody has been able to take booking ${b.ref} so far. Our team has been told and will look for someone. You can also search again or cancel.`, `/account/bookings/${b.id}`, "booking.declined"),
  ]);
  await alertUnassigned(ctx, b);
}

/** What a provider promises when confirming or quoting: that they are free, and how soon they can be there for as-soon-as-possible work. */
interface Availability { available?: boolean; arrival_minutes?: number | null }
function confirmedStart(ctx: Ctx, b: BookingRow, input: Availability): number {
  if (!input.available) throw bad("Confirm that you're available for this job.", { available: "Please confirm your availability." });
  if (b.timing === "scheduled") {
    if (b.start_at < ctx.now) throw conflict("The requested time has already passed.");
    return b.start_at;
  }
  if (!input.arrival_minutes) throw bad("Tell the customer how soon you can be there.", { arrival_minutes: "Choose an arrival time." });
  return ctx.now + input.arrival_minutes * 60_000;
}
const NOT_FREE = "You can't take this job. Check your calendar for a clash, your service approvals, and that your business address is on your profile.";

/** Assign the booking to the provider behind this offer. Exactly one concurrent caller can succeed. */
async function acceptOffer(ctx: Ctx, input: { offer_id: string } & Availability): Promise<string> {
  const providerId = ctx.user!.id;
  const offer = await one<OfferRow>(ctx.db, "SELECT * FROM booking_offers WHERE id = ? AND provider_id = ?", input.offer_id, providerId);
  if (!offer) throw notFound();
  if (offer.status !== "pending" || (offer.expires_at ?? 0) <= ctx.now) throw conflict("This offer has expired or is no longer available.");
  const b = await getRow(ctx, offer.booking_id);
  if (b?.pricing_type === "quote") throw conflict("This customer has asked for a quote. Send your price instead.");
  if (!b || b.status !== "matching") throw conflict("This job has already been taken.");
  const startAt = confirmedStart(ctx, b, input);
  const [cand] = await findCandidates(ctx, { ...matchRequest(ctx, b), startAt }, { listingId: offer.listing_id, basis: b.pricing_type, maxPricePence: b.max_price_pence, anyHours: true });
  if (!cand) {
    // A different arrival time may still work for as-soon-as-possible jobs; for a set time, move on to the next provider.
    if (b.timing === "scheduled") {
      await run(ctx.db, "UPDATE booking_offers SET status = 'withdrawn', responded_at = ? WHERE id = ?", ctx.now, offer.id);
      await advanceOffers(ctx, b.id);
    }
    throw conflict(NOT_FREE);
  }
  const settings = await getSettings(ctx.db);
  const labour = cand.pricing_type === "hourly" ? hourlyLabour(cand.unit_price_pence!, b.hours_x2!) : cand.unit_price_pence!;
  const split = serviceSplit(labour, 0, settings.commission_on_materials === "yes");
  const assigned = await run(
    ctx.db,
    `UPDATE bookings SET provider_id = ?, listing_id = ?, status = 'accepted', unit_price_pence = ?, labour_pence = ?, total_pence = ?, commission_pence = ?, entitlement_pence = ?, start_at = ?, end_at = ?, accepted_at = ?
     WHERE id = ? AND status = 'matching' AND provider_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM bookings k WHERE k.provider_id = ? AND k.id != ? AND k.status IN ${ACTIVE_BOOKING_STATUSES} AND k.start_at < ? AND k.end_at > ?)`,
    providerId, offer.listing_id, cand.unit_price_pence, labour, split.totalPence, split.commissionPence, split.entitlementPence, startAt, cand.end_at, ctx.now,
    b.id, providerId, b.id, cand.end_at, startAt,
  );
  if (!assigned) throw conflict("This job has already been taken or clashes with your calendar.");
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE booking_offers SET status = 'accepted', responded_at = ? WHERE id = ?", ctx.now, offer.id),
    stmt(ctx.db, "UPDATE booking_offers SET status = 'withdrawn', responded_at = ? WHERE booking_id = ? AND id != ? AND status IN ('pending','queued')", ctx.now, b.id, offer.id),
    eventStmt(ctx, "booking", b.id, "provider_assigned"),
    notifyStmt(ctx, b.customer_id, b.paid_pence > 0 ? "Approve your new provider" : "A provider has confirmed your booking",
      b.paid_pence > 0 ? `A new approved provider can do booking ${b.ref}. See who it is, then approve them or ask for someone else. Nothing goes ahead until you decide.` : `An approved provider is available for booking ${b.ref}. See who it is and the final price, then pay to confirm.`,
      `/account/bookings/${b.id}`, "booking.accepted"),
    ...(b.paid_pence > 0 ? [eventStmt(ctx, "booking", b.id, "replacement_proposed")] : []),
  ]);
  return b.id;
}

/**
 * Confirm a paid booking with the provider the customer has just approved (by approving them, or by choosing their quote).
 * If what they paid covers the new price it is confirmed and any difference is returned; otherwise the balance is due first.
 */
async function settleReplacement(ctx: Ctx, bookingId: string): Promise<void> {
  const b = await getRow(ctx, bookingId);
  if (!b || b.paid_pence === 0 || b.status !== "accepted" || !b.provider_id) return;
  const netPaid = b.paid_pence - Math.min(b.refunded_pence, b.paid_pence);
  const total = b.total_pence ?? 0;
  if (netPaid < total) return;
  if (!(await run(ctx.db, "UPDATE bookings SET status = 'confirmed' WHERE id = ? AND status = 'accepted'", b.id))) return;
  await ctx.db.batch([
    eventStmt(ctx, "booking", b.id, "confirmed_with_replacement", null, null),
    notifyStmt(ctx, b.provider_id, "Booking confirmed", `Booking ${b.ref} is already paid for and is confirmed.`, `/provider/jobs/${b.id}`, "payment.received"),
  ]);
  if (netPaid > total) await refundEntity(ctx, "booking", b.id, netPaid - total, "Replacement provider's price is lower", `replace:${b.id}:${b.accepted_at}`, null);
}

/** A customer who has already paid approves the replacement provider, or asks our team for someone else. */
export async function decideReplacement(ctx: Ctx, input: { booking_id: string; approve: boolean }) {
  const b = await getRow(ctx, input.booking_id);
  if (!b || b.customer_id !== ctx.user!.id) throw notFound();
  if (b.status !== "accepted" || b.paid_pence === 0 || !b.provider_id) throw conflict("There's no new provider waiting for your approval.");
  if (!input.approve) {
    await releaseProvider(ctx, b, "The customer asked for a different provider", false);
    await alertUnassigned(ctx, b);
    return { confirmed: false };
  }
  if (bookingDue(b) > 0) throw conflict(`Pay the remaining ${gbp(bookingDue(b))} to approve this provider.`);
  await ctx.db.batch([eventStmt(ctx, "booking", b.id, "replacement_approved")]);
  await settleReplacement(ctx, b.id);
  return { confirmed: true };
}

/** Confirm availability for a job, turn it down, or withdraw a quote the customer hasn't accepted yet. */
export async function respondOffer(ctx: Ctx, input: { offer_id: string; accept: boolean } & Availability) {
  const user = ctx.user!;
  if (input.accept) return { booking_id: await acceptOffer(ctx, input) };
  const declined = await one<{ booking_id: string }>(
    ctx.db,
    `UPDATE booking_offers SET status = 'declined', responded_at = ? WHERE id = ? AND provider_id = ?
     AND (status = 'pending' OR (status = 'accepted' AND EXISTS (SELECT 1 FROM bookings b WHERE b.id = booking_offers.booking_id AND b.provider_id IS NULL AND b.status IN ('quote_requested','quoted')))) RETURNING booking_id`,
    ctx.now, input.offer_id, user.id);
  if (!declined) throw conflict("This offer is no longer open.");
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE booking_revisions SET status = 'superseded', responded_at = ? WHERE booking_id = ? AND provider_id = ? AND kind = 'quote' AND status = 'proposed'", ctx.now, declined.booking_id, user.id),
    eventStmt(ctx, "booking", declined.booking_id, "offer_declined"),
  ]);
  await advanceOffers(ctx, declined.booking_id);
  return {};
}

/** How long a quote for as-soon-as-possible work can be accepted. Quotes for a set time hold until that time. */
const asapQuoteMs = (settings: Settings) => (settings.quote_ttl_minutes ?? 720) * 60_000;

/** Housekeeping: expire unanswered offers and release bookings that were never paid. Safe to run repeatedly. */
export async function expireStaleBookings(ctx: Ctx, bookingId?: string): Promise<void> {
  const expired = await all<{ booking_id: string }>(
    ctx.db,
    `UPDATE booking_offers SET status = 'expired', responded_at = ?1 WHERE status = 'pending' AND expires_at <= ?1 ${bookingId ? "AND booking_id = ?2" : ""} RETURNING booking_id`,
    ...(bookingId ? [ctx.now, bookingId] : [ctx.now]),
  );
  for (const id of new Set(expired.map((e) => e.booking_id))) {
    await eventStmt(ctx, "booking", id, "offer_expired", null, null).run();
    await advanceOffers(ctx, id);
  }
  // A promise to arrive soon doesn't hold for long: an as-soon-as-possible quote nobody accepted lapses like an unanswered request.
  const lapsed = await all<{ booking_id: string; provider_id: string }>(
    ctx.db,
    `UPDATE booking_revisions SET status = 'superseded', responded_at = ?1 WHERE kind = 'quote' AND status = 'proposed' AND created_at <= ?2
     AND EXISTS (SELECT 1 FROM bookings b WHERE b.id = booking_revisions.booking_id AND b.timing = 'asap' AND b.provider_id IS NULL) ${bookingId ? "AND booking_id = ?3" : ""} RETURNING booking_id, provider_id`,
    ...[ctx.now, ctx.now - asapQuoteMs(await getSettings(ctx.db)), ...(bookingId ? [bookingId] : [])]);
  for (const q of lapsed) {
    await run(ctx.db, "UPDATE booking_offers SET status = 'expired', responded_at = ? WHERE booking_id = ? AND provider_id = ? AND status = 'accepted'", ctx.now, q.booking_id, q.provider_id);
    await advanceOffers(ctx, q.booking_id);
  }
  if (bookingId) return;
  // A request left with nobody to answer it (e.g. an interrupted request) moves on to the next provider, or is reported as unassigned.
  const stalled = await all<{ id: string }>(ctx.db, "SELECT b.id FROM bookings b WHERE b.status IN ('matching','quote_requested') AND b.provider_id IS NULL AND NOT EXISTS (SELECT 1 FROM booking_offers o WHERE o.booking_id = b.id AND (o.status = 'accepted' OR (o.status = 'pending' AND o.expires_at > ?))) LIMIT 25", ctx.now);
  for (const s of stalled) await advanceOffers(ctx, s.id);
  // Unpaid bookings cannot go ahead: release the provider's calendar once the start time has clearly passed.
  const unpaid = await all<BookingRow>(ctx.db, "SELECT * FROM bookings WHERE status = 'accepted' AND paid_pence = 0 AND ((timing = 'scheduled' AND start_at < ?) OR (timing = 'asap' AND accepted_at < ?)) LIMIT 25", ctx.now - 3_600_000, ctx.now - 2 * 3_600_000);
  for (const b of unpaid) await doCancel({ ...ctx, user: null }, b, "Payment was not received in time", ["accepted"]);
  // A scheduled request whose start time has gone by with nobody assigned, or no quote agreed, can no longer happen as asked.
  // Only ones nothing was ever paid towards are closed here; anything holding money goes through the normal cancellation and refund.
  const stale = await all<BookingRow>(ctx.db, "SELECT * FROM bookings WHERE status IN ('unassigned','quote_requested','quoted') AND timing = 'scheduled' AND start_at < ? AND paid_pence = 0 AND tip_pence = 0 ORDER BY start_at LIMIT 25", ctx.now);
  for (const b of stale) {
    const reason = b.status === "unassigned" ? "Expired before a provider was agreed" : "Expired before a quote was agreed";
    await doCancel({ ...ctx, user: null }, b, reason, [b.status]).catch((e) => {
      if (!(e instanceof AppError)) throw e; // changed state meanwhile: leave it alone
    });
  }
}

/**
 * Cron: confirm completion for the customer when they have neither confirmed nor reported a problem within the
 * period the founder has set. Off while that setting is unset. Uses the same confirmation and settlement path as
 * a customer's own confirmation, and says on the timeline that it was automatic.
 */
export async function autoConfirmCompletions(ctx: Ctx): Promise<void> {
  const hours = (await getSettings(ctx.db)).completion_auto_confirm_hours;
  if (hours == null) return;
  const due = await all<BookingRow>(
    ctx.db,
    `SELECT * FROM bookings b WHERE b.status = 'completed' AND b.customer_confirmed_at IS NULL AND b.completed_at IS NOT NULL AND b.completed_at <= ?
     AND NOT EXISTS (SELECT 1 FROM events e WHERE e.entity_type = 'booking' AND e.entity_id = b.id AND e.type IN ('disputed','card_dispute_opened'))
     ORDER BY b.completed_at LIMIT 25`,
    ctx.now - hours * 3_600_000);
  const system = { ...ctx, user: null };
  for (const b of due) {
    try {
      await confirmAndSettle(system, b, `Confirmed automatically: the customer did not respond within ${hours} hour${hours === 1 ? "" : "s"}`);
      await notifyStmt(system, b.customer_id, "Booking confirmed automatically", `Booking ${b.ref} was marked complete by your provider and has now been confirmed, as no problem was reported within ${hours} hour${hours === 1 ? "" : "s"}.`, `/account/bookings/${b.id}`).run();
    } catch (e) {
      if (!(e instanceof AppError)) throw e; // confirmed or disputed meanwhile
    }
  }
}

// Quotes and change requests ------------------------------------------------------
type RevisionInput = { booking_id: string; labour_pence: number; materials_pence: number; note: string | null; duration_minutes?: number | null } & Availability;
interface RevisionRow { id: string; booking_id: string; provider_id: string; kind: "quote" | "change"; labour_pence: number; materials_pence: number; arrival_minutes: number | null; duration_minutes: number | null }

export async function proposeRevision(ctx: Ctx, input: RevisionInput) {
  const user = ctx.user!;
  const b = await getRow(ctx, input.booking_id);
  if (!b) throw notFound();
  // Several providers may quote for an open request; only the assigned provider can ask to change an agreed price.
  const quoting = b.pricing_type === "quote" && isOpen(b);
  const offer = quoting ? await one<OfferRow>(ctx.db, "SELECT * FROM booking_offers WHERE booking_id = ? AND provider_id = ?", b.id, user.id) : null;
  if (quoting ? !offer : b.provider_id !== user.id) throw notFound();
  if (!quoting && !["accepted", "confirmed", "en_route", "in_progress"].includes(b.status)) throw conflict("The price can't be changed at this stage.");
  const settings = await getSettings(ctx.db);
  if (input.materials_pence > 0 && settings.commission_on_materials == null) throw bad("Materials can't be itemised separately yet. Include everything in a single price or contact support.", { materials_gbp: "Not available yet." });
  const total = input.labour_pence + input.materials_pence;
  if (total < 100 || total > 5_000_000) throw bad("Enter a total between £1 and £50,000.", { labour_gbp: "Check the amount." });
  if (offer) return sendQuote(ctx, b, offer, input);
  if (total === b.total_pence && input.materials_pence === b.materials_pence) throw bad("That's the same as the current price.");
  const id = newId("rev");
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE booking_revisions SET status = 'superseded', responded_at = ? WHERE booking_id = ? AND status = 'proposed'", ctx.now, b.id),
    stmt(ctx.db, "INSERT INTO booking_revisions (id, booking_id, provider_id, kind, labour_pence, materials_pence, note, created_at) VALUES (?,?,?,'change',?,?,?,?)", id, b.id, user.id, input.labour_pence, input.materials_pence, input.note, ctx.now),
    eventStmt(ctx, "booking", b.id, "change_requested", input.note),
    notifyStmt(ctx, b.customer_id, "Price change needs your approval", `Review and respond for booking ${b.ref}.`, `/account/bookings/${b.id}`, "booking.price_change"),
  ]);
  return { id };
}

/** A quote is also a commitment: the provider confirms they can attend, how soon and for how long. A new one replaces their last. */
async function sendQuote(ctx: Ctx, b: BookingRow, offer: OfferRow, input: RevisionInput) {
  const providerId = offer.provider_id;
  if (offer.status !== "accepted" && !(offer.status === "pending" && (offer.expires_at ?? 0) > ctx.now)) throw conflict("This request is no longer open to you.");
  if (containsContact(input.note)) throw bad("Leave out phone numbers, email addresses and links. You can message the customer here once they choose your quote.", { note: "Remove contact details." });
  const startAt = confirmedStart(ctx, b, input);
  const [cand] = await findCandidates(ctx, { ...matchRequest(ctx, b), startAt, minutes: input.duration_minutes ?? null }, { listingId: offer.listing_id, basis: "quote", anyHours: true });
  if (!cand) throw conflict(NOT_FREE);
  const id = newId("rev");
  // Every write depends on the request still being open, so a quote can't land after another was chosen or the customer cancelled.
  const open = "EXISTS (SELECT 1 FROM bookings WHERE id = ? AND provider_id IS NULL AND status IN ('quote_requested','quoted'))";
  const results = await ctx.db.batch([
    stmt(ctx.db, `UPDATE booking_offers SET status = 'accepted', responded_at = ? WHERE id = ? AND status IN ('pending','accepted') AND ${open}`, ctx.now, offer.id, b.id),
    stmt(ctx.db, `UPDATE booking_revisions SET status = 'superseded', responded_at = ? WHERE booking_id = ? AND provider_id = ? AND status = 'proposed' AND ${open}`, ctx.now, b.id, providerId, b.id),
    stmt(ctx.db, `INSERT INTO booking_revisions (id, booking_id, provider_id, kind, labour_pence, materials_pence, note, created_at, arrival_minutes, duration_minutes)
      SELECT ?,?,?,'quote',?,?,?,?,?,? WHERE ${open}`,
      id, b.id, providerId, input.labour_pence, input.materials_pence, input.note, ctx.now, b.timing === "asap" ? input.arrival_minutes! : null, cand.duration_minutes, b.id),
    stmt(ctx.db, "UPDATE bookings SET status = 'quoted' WHERE id = ? AND provider_id IS NULL AND status IN ('quote_requested','quoted')", b.id),
  ]);
  if (!results[0].meta.changes) throw conflict("This request is no longer open.");
  await ctx.db.batch([
    eventStmt(ctx, "booking", b.id, "quote_sent"),
    notifyStmt(ctx, b.customer_id, "You have a new quote", `Compare the quotes for booking ${b.ref} and choose the one you prefer.`, `/account/bookings/${b.id}`, "booking.quote"),
  ]);
  return { id };
}

/** The customer picks one quote: that provider gets the job and everyone else is released. */
async function chooseQuote(ctx: Ctx, b: BookingRow, rev: RevisionRow) {
  const startAt = b.timing === "asap" ? ctx.now + (rev.arrival_minutes ?? 0) * 60_000 : b.start_at;
  if (startAt < ctx.now) throw conflict("The requested time has passed. Please make a new booking.");
  const offer = await one<OfferRow>(ctx.db, "SELECT * FROM booking_offers WHERE booking_id = ? AND provider_id = ? AND status = 'accepted'", b.id, rev.provider_id);
  const [cand] = offer ? await findCandidates(ctx, { ...matchRequest(ctx, b), startAt, minutes: rev.duration_minutes }, { listingId: offer.listing_id, basis: "quote", anyHours: true }) : [];
  const split = serviceSplit(rev.labour_pence, rev.materials_pence, (await getSettings(ctx.db)).commission_on_materials === "yes");
  const assigned = cand ? await run(
    ctx.db,
    `UPDATE bookings SET provider_id = ?, listing_id = ?, status = 'accepted', labour_pence = ?, materials_pence = ?, total_pence = ?, commission_pence = ?, entitlement_pence = ?, start_at = ?, end_at = ?, accepted_at = ?
     WHERE id = ? AND status IN ('quoted','quote_requested') AND provider_id IS NULL AND EXISTS (SELECT 1 FROM booking_revisions WHERE id = ? AND status = 'proposed')
     AND NOT EXISTS (SELECT 1 FROM bookings k WHERE k.provider_id = ? AND k.id != ? AND k.status IN ${ACTIVE_BOOKING_STATUSES} AND k.start_at < ? AND k.end_at > ?)`,
    cand.provider_id, cand.listing_id, rev.labour_pence, rev.materials_pence, split.totalPence, split.commissionPence, split.entitlementPence, startAt, cand.end_at, ctx.now,
    b.id, rev.id, cand.provider_id, b.id, cand.end_at, startAt) : 0;
  if (!assigned) {
    if ((await getRow(ctx, b.id))?.provider_id) throw conflict("You've already chosen a quote for this booking.");
    const dropped = await run(ctx.db, "UPDATE booking_revisions SET status = 'superseded', responded_at = ? WHERE id = ? AND status = 'proposed'", ctx.now, rev.id);
    if (!dropped) throw conflict("That quote has just changed. Check the latest quotes and choose again.");
    // They were free when they quoted but have since taken other work or lost eligibility, so the quote comes off the list.
    await run(ctx.db, "UPDATE booking_offers SET status = 'withdrawn', responded_at = ? WHERE booking_id = ? AND provider_id = ?", ctx.now, b.id, rev.provider_id);
    await advanceOffers(ctx, b.id);
    throw conflict("That provider is no longer available for this job, so their quote has been removed. Please choose another.");
  }
  const others = await all<{ provider_id: string }>(ctx.db, "SELECT provider_id FROM booking_offers WHERE booking_id = ? AND provider_id != ? AND status IN ('pending','accepted')", b.id, rev.provider_id);
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE booking_revisions SET status = CASE WHEN id = ? THEN 'accepted' ELSE 'superseded' END, responded_at = ? WHERE booking_id = ? AND status = 'proposed'", rev.id, ctx.now, b.id),
    stmt(ctx.db, "UPDATE booking_offers SET status = 'withdrawn', responded_at = ? WHERE booking_id = ? AND provider_id != ? AND status IN ('pending','queued','accepted')", ctx.now, b.id, rev.provider_id),
    eventStmt(ctx, "booking", b.id, "quote_accepted"),
    notifyStmt(ctx, rev.provider_id, "Quote accepted", `The customer chose your quote for booking ${b.ref}. The job is confirmed once they pay.`, `/provider/jobs/${b.id}`, "booking.accepted"),
    ...others.map((o) => notifyStmt(ctx, o.provider_id, "Another quote was chosen", `The customer went with a different quote for booking ${b.ref}.`, "/provider/jobs")),
  ]);
  await settleReplacement(ctx, b.id);
  return {};
}

export async function respondRevision(ctx: Ctx, input: { revision_id: string; accept: boolean }) {
  const user = ctx.user!;
  const rev = await one<RevisionRow>(ctx.db, "SELECT * FROM booking_revisions WHERE id = ? AND status = 'proposed'", input.revision_id);
  const b = rev ? await getRow(ctx, rev.booking_id) : null;
  if (!rev || !b || b.customer_id !== user.id) throw notFound();
  if (["cancelled", "completed", "disputed"].includes(b.status)) throw conflict("This booking can no longer be changed.");
  if (rev.kind === "quote" && input.accept) return chooseQuote(ctx, b, rev);
  const claimed = await run(ctx.db, "UPDATE booking_revisions SET status = ?, responded_at = ? WHERE id = ? AND status = 'proposed'", input.accept ? "accepted" : "rejected", ctx.now, rev.id);
  if (!claimed) throw conflict("This has already been answered.");
  if (!input.accept) {
    await ctx.db.batch([
      eventStmt(ctx, "booking", b.id, rev.kind === "quote" ? "quote_declined" : "change_declined"),
      notifyStmt(ctx, rev.provider_id, rev.kind === "quote" ? "Quote declined" : "Price change declined", `The customer declined for booking ${b.ref}.${rev.kind === "quote" ? " You can send a different price while the request is open." : ""}`, `/provider/jobs/${b.id}`, "booking.declined"),
    ]);
    if (rev.kind === "quote") await advanceOffers(ctx, b.id); // ask the next provider, and show what is left to compare
    return {};
  }
  const settings = await getSettings(ctx.db);
  const split = serviceSplit(rev.labour_pence, rev.materials_pence, settings.commission_on_materials === "yes");
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE bookings SET labour_pence = ?, materials_pence = ?, total_pence = ?, commission_pence = ?, entitlement_pence = ? WHERE id = ?", rev.labour_pence, rev.materials_pence, split.totalPence, split.commissionPence, split.entitlementPence, b.id),
    eventStmt(ctx, "booking", b.id, "change_approved"),
    notifyStmt(ctx, b.provider_id!, "Price change approved", `The customer approved for booking ${b.ref}.`, `/provider/jobs/${b.id}`, "booking.accepted"),
  ]);
  // A lower agreed total after payment is returned straight away; a higher one becomes an amount due.
  const netPaid = b.paid_pence - Math.min(b.refunded_pence, b.paid_pence);
  if (netPaid > split.totalPence) await refundEntity(ctx, "booking", b.id, netPaid - split.totalPence, "Agreed price reduced", `change:${rev.id}`, null);
  return {};
}

// Payment ------------------------------------------------------------------------
/** The trader information a customer is owed before paying. Phone and email stay private: contact is through the booking's messages. */
const traderDetails = (ctx: Ctx, providerId: string | null) => providerId
  ? one<{ display_name: string; legal_name: string; type: "individual" | "company"; company_number: string | null; business_address: string | null }>(
    ctx.db, "SELECT display_name, legal_name, type, company_number, business_address FROM provider_profiles WHERE user_id = ?", providerId)
  : Promise.resolve(null);

export async function payBooking(ctx: Ctx, input: { booking_id: string; tip_pence: number | null }) {
  const user = ctx.user!;
  const b = await getRow(ctx, input.booking_id);
  if (!b || b.customer_id !== user.id) throw notFound();
  const settings = await getSettings(ctx.db);
  if (!servicesReadiness(ctx.env, settings).ok) throw unavailable("Online payments aren't available yet.");
  if (!["accepted", "confirmed", "en_route", "in_progress", "completed"].includes(b.status) || b.total_pence == null) throw conflict("This booking isn't ready for payment.");
  const due = bookingDue(b);
  if (due <= 0) throw conflict("There's nothing to pay.");
  const first = b.paid_pence === 0;
  let tip = 0;
  if (input.tip_pence) {
    if (!settings.tips_enabled) throw bad("Tips aren't available.");
    if (input.tip_pence > 50_000) throw bad("Tips are limited to £500.", { tip_gbp: "At most £500." });
    tip = input.tip_pence;
  }
  // Who the trader is and where they are established must be available to the customer before any money is taken.
  if (!(await traderDetails(ctx, b.provider_id))?.business_address) throw conflict("The provider's business details aren't complete yet, so payment can't be taken. Please contact support.");
  const category = await one<{ name: string }>(ctx.db, "SELECT name FROM categories WHERE id = ?", b.category_id);
  return createCheckout(ctx, {
    kind: first ? "booking" : "booking_adjustment", entityType: "booking", entityId: b.id, ref: b.ref,
    lines: [{ name: `${first ? "" : "Additional payment — "}${category?.name ?? "Service booking"} (${b.ref})`, amountPence: due }],
    tipPence: tip, returnPath: `/account/bookings/${b.id}`,
  });
}

// Progress -----------------------------------------------------------------------
const PROGRESS: Record<string, string[]> = { confirmed: ["en_route", "in_progress"], en_route: ["in_progress"], in_progress: ["completed"] };

export async function progressBooking(ctx: Ctx, input: { booking_id: string; to: "en_route" | "in_progress" | "completed"; note: string | null; evidence_keys: string[] }) {
  const user = ctx.user!;
  const b = await getRow(ctx, input.booking_id);
  if (!b || b.provider_id !== user.id) throw notFound();
  if (!PROGRESS[b.status]?.includes(input.to)) throw conflict(b.status === "accepted" ? "The customer hasn't paid yet, so this job can't start." : "That update isn't possible at this stage.");
  const extra = input.to === "in_progress" ? ", started_at = ?" : input.to === "completed" ? ", completed_at = ?" : "";
  const changed = await run(ctx.db, `UPDATE bookings SET status = ?${extra} WHERE id = ? AND status = ? AND provider_id = ?`, ...(extra ? [input.to, ctx.now, b.id, b.status, user.id] : [input.to, b.id, b.status, user.id]));
  if (!changed) throw conflict("This booking was updated elsewhere. Refresh and try again.");
  const titles = { en_route: "Your provider is on the way", in_progress: "Work has started", completed: "Work completed — please confirm" } as const;
  await ctx.db.batch([
    eventStmt(ctx, "booking", b.id, input.to, input.note),
    notifyStmt(ctx, b.customer_id, titles[input.to], `Booking ${b.ref}.`, `/account/bookings/${b.id}`),
    // Location is shared only while travelling: the last position is dropped on arrival, not left on show as if it were current.
    ...(input.to !== "en_route" ? [stmt(ctx.db, "DELETE FROM locations WHERE entity_type = 'booking' AND entity_id = ?", b.id)] : []),
    ...input.evidence_keys.slice(0, 6).map((key) => stmt(ctx.db, "UPDATE uploads SET entity_type = 'booking', entity_id = ? WHERE key = ? AND user_id = ? AND purpose = 'evidence' AND entity_id IS NULL", b.id, key, user.id)),
  ]);
  return {};
}

async function confirmAndSettle(ctx: Ctx, b: BookingRow, note: string | null) {
  const changed = await run(ctx.db, "UPDATE bookings SET customer_confirmed_at = ? WHERE id = ? AND status = 'completed' AND customer_confirmed_at IS NULL", ctx.now, b.id);
  if (!changed) throw conflict("Completion has already been confirmed.");
  await ctx.db.batch([
    eventStmt(ctx, "booking", b.id, "completion_confirmed", note),
    notifyStmt(ctx, b.provider_id!, "Completion confirmed", `Booking ${b.ref} was confirmed as complete.`, `/provider/jobs/${b.id}`),
  ]);
  return settleBooking(ctx, b.id);
}

export async function confirmCompletion(ctx: Ctx, input: { booking_id: string }) {
  const b = await getRow(ctx, input.booking_id);
  if (!b || b.customer_id !== ctx.user!.id) throw notFound();
  if (b.status !== "completed") throw conflict("The provider hasn't marked this work as completed.");
  await confirmAndSettle(ctx, b, null);
  return {};
}

// Cancellation and disputes ----------------------------------------------------------
async function doCancel(ctx: Ctx, b: BookingRow, reason: string, from: string[]): Promise<void> {
  const changed = await run(ctx.db, `UPDATE bookings SET status = 'cancelled', cancel_reason = ?, cancelled_by = ? WHERE id = ? AND status IN (${from.map(() => "?").join(",")})`, reason, ctx.user?.id ?? null, b.id, ...from);
  if (!changed) throw conflict("This booking can no longer be cancelled here.");
  const others = [b.customer_id, b.provider_id].filter((id): id is string => Boolean(id) && id !== ctx.user?.id);
  const quoted = b.provider_id ? [] : await all<{ provider_id: string }>(ctx.db, "SELECT provider_id FROM booking_offers WHERE booking_id = ? AND status = 'accepted'", b.id);
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE booking_offers SET status = 'withdrawn', responded_at = ? WHERE booking_id = ? AND (status IN ('pending','queued') OR (status = 'accepted' AND ? = 0))", ctx.now, b.id, b.provider_id ? 1 : 0),
    stmt(ctx.db, "UPDATE booking_revisions SET status = 'superseded', responded_at = ? WHERE booking_id = ? AND status = 'proposed'", ctx.now, b.id),
    stmt(ctx.db, "DELETE FROM locations WHERE entity_type = 'booking' AND entity_id = ?", b.id),
    eventStmt(ctx, "booking", b.id, "cancelled", reason),
    ...others.map((id) => notifyStmt(ctx, id, "Booking cancelled", `Booking ${b.ref} was cancelled: ${reason}`, id === b.customer_id ? `/account/bookings/${b.id}` : `/provider/jobs/${b.id}`, "booking.cancelled")),
    ...quoted.map((q) => notifyStmt(ctx, q.provider_id, "Booking cancelled", `The request you quoted for (${b.ref}) has been cancelled.`, `/provider/jobs/${b.id}`, "booking.cancelled")),
  ]);
  const refundable = b.paid_pence + b.tip_pence - b.refunded_pence;
  if (refundable > 0) await refundEntity(ctx, "booking", b.id, refundable, `Booking cancelled: ${reason}`, `cancel:${b.id}`, ctx.user?.id ?? null);
}

export async function cancelBooking(ctx: Ctx, input: { booking_id: string; reason: string }) {
  const user = ctx.user!;
  const b = await getRow(ctx, input.booking_id);
  if (!b) throw notFound();
  if (b.customer_id === user.id) await doCancel(ctx, b, input.reason, ["matching", "unassigned", "quote_requested", "quoted", "accepted", "confirmed"]);
  else if (b.provider_id === user.id) await doCancel(ctx, b, input.reason, ["accepted", "confirmed"]);
  else throw notFound();
  return {};
}

export async function disputeBooking(ctx: Ctx, input: { booking_id: string; reason: string }) {
  const user = ctx.user!;
  const b = await getRow(ctx, input.booking_id);
  if (!b || (b.customer_id !== user.id && b.provider_id !== user.id)) throw notFound();
  const changed = await run(ctx.db, "UPDATE bookings SET status_before_dispute = status, status = 'disputed' WHERE id = ? AND status IN ('confirmed','en_route','in_progress','completed') AND transfer_status != 'transferred'", b.id);
  if (!changed) throw conflict("A problem can't be raised on this booking here. Please contact support.");
  const caseId = newId("cas");
  const other = b.customer_id === user.id ? b.provider_id : b.customer_id;
  await ctx.db.batch([
    stmt(ctx.db, "INSERT INTO support_cases (id, ref, user_id, entity_type, entity_id, subject, kind, created_at, updated_at) VALUES (?,?,?,'booking',?,?,'dispute',?,?)", caseId, newRef("SC"), user.id, b.id, `Problem with booking ${b.ref}`, ctx.now, ctx.now),
    stmt(ctx.db, "INSERT INTO messages (id, entity_type, entity_id, sender_id, body, created_at) VALUES (?,'case',?,?,?,?)", newId("msg"), caseId, user.id, input.reason, ctx.now),
    eventStmt(ctx, "booking", b.id, "disputed", input.reason),
    ...(other ? [notifyStmt(ctx, other, "A problem was reported", `Booking ${b.ref} is under review by SoConvenient.`, other === b.customer_id ? `/account/bookings/${b.id}` : `/provider/jobs/${b.id}`)] : []),
  ]);
  await alertStaff(ctx, "bookings.manage", "Problem reported on a booking", `Booking ${b.ref}: ${input.reason}`, `/admin/bookings/${b.id}`);
  return { case_id: caseId };
}

/** The customer asks us to look again, or to invite more quotes. Price consent is given afresh. */
export async function rematchBooking(ctx: Ctx, input: { booking_id: string; max_price_pence: number | null }) {
  const b = await getRow(ctx, input.booking_id);
  if (!b || b.customer_id !== ctx.user!.id) throw notFound();
  const basis = b.pricing_type ?? "quote";
  const quoting = basis === "quote";
  if (!isOpen(b) || (b.status !== "unassigned" && !quoting)) throw conflict("This booking isn't waiting for a provider.");
  if (b.paid_pence > 0) throw conflict("You've already paid for this booking, so our team is arranging a replacement for you to approve.");
  if (!servicesReadiness(ctx.env, await getSettings(ctx.db)).ok) throw unavailable("Service bookings aren't open at the moment.");
  const req = matchRequest(ctx, b);
  if (req.startAt < ctx.now) throw conflict("The requested time has passed. Please make a new booking.");
  const cap = quoting ? null : input.max_price_pence;
  const tried = await all<{ provider_id: string }>(ctx.db, "SELECT provider_id FROM booking_offers WHERE booking_id = ?", b.id);
  const candidates = await findCandidates(ctx, req, { categoryId: b.category_id, basis, maxPricePence: cap, excludeProviders: [b.customer_id, ...tried.map((t) => t.provider_id)] });
  if (!candidates.length) throw conflict("No other eligible provider is available right now.");
  const last = await one<{ r: number | null }>(ctx.db, "SELECT MAX(rank) AS r FROM booking_offers WHERE booking_id = ?", b.id);
  const changed = await run(ctx.db, "UPDATE bookings SET status = ?, mode = 'auto', max_price_pence = ?, start_at = ?, end_at = ? WHERE id = ? AND status = ? AND provider_id IS NULL",
    b.status === "unassigned" ? (quoting ? "quote_requested" : "matching") : b.status, cap, req.startAt, req.startAt + (b.end_at - b.start_at), b.id, b.status);
  if (!changed) throw conflict("This booking was updated elsewhere.");
  await ctx.db.batch([
    ...candidates.slice(0, 10).map((c, i) => stmt(ctx.db, "INSERT INTO booking_offers (id, booking_id, provider_id, listing_id, rank, unit_price_pence, status) VALUES (?,?,?,?,?,?,'queued')", newId("off"), b.id, c.provider_id, c.listing_id, (last?.r ?? 0) + 1 + i, c.unit_price_pence)),
    eventStmt(ctx, "booking", b.id, "rematch_requested"),
  ]);
  await advanceOffers(ctx, b.id);
  return {};
}

// Reviews -----------------------------------------------------------------------
export async function reviewBooking(ctx: Ctx, input: { booking_id: string; rating: number; body: string | null }) {
  const b = await getRow(ctx, input.booking_id);
  if (!b || b.customer_id !== ctx.user!.id) throw notFound();
  if (b.status !== "completed" || !b.provider_id) throw conflict("You can review once the work is completed.");
  try {
    await run(ctx.db, "INSERT INTO reviews (id, booking_id, customer_id, provider_id, listing_id, rating, body, created_at) VALUES (?,?,?,?,?,?,?,?)", newId("rvw"), b.id, b.customer_id, b.provider_id, b.listing_id, input.rating, input.body, ctx.now);
  } catch (e) {
    if (String(e).includes("UNIQUE")) throw conflict("You've already reviewed this booking.");
    throw e;
  }
  await notifyStmt(ctx, b.provider_id, "New review", `You received a ${input.rating}-star review for booking ${b.ref}.`, "/provider/reviews").run();
  return {};
}

export async function reportReview(ctx: Ctx, input: { review_id: string; reason: string }) {
  await rateLimit(ctx, `report:${ctx.user!.id}`, 10, 3600);
  const changed = await run(ctx.db, "UPDATE reviews SET reported_at = ?, reported_by = ?, report_reason = ? WHERE id = ? AND reported_at IS NULL", ctx.now, ctx.user!.id, input.reason, input.review_id);
  if (!changed) throw conflict("This review has already been reported or doesn't exist.");
  return {};
}

// Staff actions ---------------------------------------------------------------------
/** Turn an unallocated set-price request into a quotation request, so staff can gather and publish quotes for it. */
async function convertToQuote(ctx: Ctx, b: BookingRow): Promise<BookingRow> {
  if (b.pricing_type === "quote") return b;
  if (b.status !== "unassigned" || b.provider_id) throw conflict("Only a request that is waiting to be allocated can be switched to quotes.");
  const changed = await run(ctx.db, "UPDATE bookings SET pricing_type = 'quote', max_price_pence = NULL, hours_x2 = NULL WHERE id = ? AND status = 'unassigned' AND provider_id IS NULL AND pricing_type != 'quote'", b.id);
  if (!changed) throw conflict("This booking was updated elsewhere. Refresh and try again.");
  await ctx.db.batch([
    eventStmt(ctx, "booking", b.id, "switched_to_quotes"),
    auditStmt(ctx, "booking.switch_to_quotes", "booking", b.id, null),
  ]);
  return (await getRow(ctx, b.id))!;
}

/**
 * Offer the job to one or more chosen providers (or ask them to quote). Their usual hours and online status don't have
 * to match, because each confirms the job themselves; approval, area, calendar and the customer's budget still apply.
 */
export async function staffAssign(ctx: Ctx, input: { booking_id: string; listing_ids: string[]; reason: string; as_quote?: boolean }) {
  let b = await getRow(ctx, input.booking_id);
  if (!b) throw notFound();
  if (!isOpen(b)) throw conflict("Only a booking without a provider can be allocated.");
  const ids = [...new Set(input.listing_ids)];
  if (!ids.length) throw bad("Choose at least one provider.");
  if (ids.length > 10) throw bad("Choose up to 10 providers at a time.");
  if (input.as_quote) b = await convertToQuote(ctx, b);
  const req = matchRequest(ctx, b);
  if (req.startAt < ctx.now) throw conflict("The requested time has passed.");
  const sent: string[] = [];
  const skipped: AppError[] = [];
  for (const listingId of ids) {
    const [cand] = await findCandidates(ctx, req, { listingId, basis: b.pricing_type, maxPricePence: b.max_price_pence, anyHours: true, excludeProviders: [b.customer_id] });
    if (!cand) {
      skipped.push(bad("A chosen provider isn't eligible for this booking (approval, area, calendar, pricing basis, business address or the customer's budget)."));
      continue;
    }
    const readOffer = () => one<OfferRow>(ctx.db, "SELECT * FROM booking_offers WHERE booking_id = ? AND provider_id = ?", b!.id, cand.provider_id);
    const prior = await readOffer();
    if (prior && (prior.status === "accepted" || (prior.status === "pending" && (prior.expires_at ?? 0) > ctx.now))) {
      skipped.push(conflict(`${cand.display_name} has already been asked and can still answer.`));
      continue;
    }
    const last = await one<{ r: number | null }>(ctx.db, "SELECT MAX(rank) AS r FROM booking_offers WHERE booking_id = ?", b.id);
    await ctx.db.batch([
      stmt(ctx.db, "UPDATE bookings SET status = CASE WHEN status != 'unassigned' THEN status WHEN pricing_type = 'quote' THEN 'quote_requested' ELSE 'matching' END, mode = 'manual', start_at = ?, end_at = ? WHERE id = ? AND provider_id IS NULL AND status IN ('matching','unassigned','quote_requested','quoted')", req.startAt, req.startAt + (b.end_at - b.start_at), b.id),
      stmt(ctx.db, "INSERT INTO booking_offers (id, booking_id, provider_id, listing_id, rank, unit_price_pence, status, source) VALUES (?,?,?,?,?,?,'queued','staff') ON CONFLICT(booking_id, provider_id) DO UPDATE SET status = 'queued', listing_id = excluded.listing_id, rank = excluded.rank, source = 'staff'",
        newId("off"), b.id, cand.provider_id, cand.listing_id, (last?.r ?? 0) + 1, cand.unit_price_pence),
      eventStmt(ctx, "booking", b.id, "staff_offered", `Offered to ${cand.display_name}: ${input.reason}`),
      auditStmt(ctx, "booking.assign", "booking", b.id, input.reason, { provider: cand.provider_id }),
    ]);
    // Sent straight away, not behind whoever is next in the automatic queue.
    const [fresh, offer] = await Promise.all([getRow(ctx, b.id), readOffer()]);
    if (!fresh || !offer || !isOpen(fresh)) break;
    await sendOffer(ctx, fresh, offer, await getSettings(ctx.db));
    if ((await readOffer())?.status === "pending") sent.push(cand.display_name);
    else skipped.push(conflict(`${cand.display_name} couldn't be asked.`));
  }
  if (!sent.length) throw skipped[0] ?? conflict("Nobody could be asked.");
  await advanceOffers(ctx, b.id);
  return { sent: sent.length, skipped: skipped.map((e) => e.message) };
}

/**
 * Record a quote a provider gave SoConvenient directly (for example by phone) and publish it for the customer to
 * compare. The provider must have confirmed they're available; they're told it was recorded and can change or
 * withdraw it from their portal like any quote they sent themselves.
 */
export async function staffRecordQuote(ctx: Ctx, input: { booking_id: string; listing_id: string; labour_pence: number; materials_pence: number; note: string | null; duration_minutes: number | null; reason: string } & Availability) {
  let b = await getRow(ctx, input.booking_id);
  if (!b) throw notFound();
  if (!isOpen(b)) throw conflict("Quotes can only be added while the request has no provider.");
  if (!input.available) throw bad("Record a quote only once the provider has confirmed they're available.", { available: "The provider must confirm their availability." });
  if (input.materials_pence > 0 && (await getSettings(ctx.db)).commission_on_materials == null) throw bad("Materials can't be itemised separately yet. Record a single price.", { materials_gbp: "Not available yet." });
  const total = input.labour_pence + input.materials_pence;
  if (total < 100 || total > 5_000_000) throw bad("Enter a total between £1 and £50,000.", { labour_gbp: "Check the amount." });
  if (containsContact(input.note)) throw bad("Leave out phone numbers, email addresses and links: the customer sees this note.", { note: "Remove contact details." });
  const req = matchRequest(ctx, b);
  const [cand] = req.startAt < ctx.now ? [] : await findCandidates(ctx, req, { listingId: input.listing_id, basis: "quote", anyHours: true, excludeProviders: [b.customer_id] });
  if (!cand) throw bad("That provider isn't eligible for this request (approval, area, calendar or business address), or the requested time has passed.");
  b = await convertToQuote(ctx, b);
  const last = await one<{ r: number | null }>(ctx.db, "SELECT MAX(rank) AS r FROM booking_offers WHERE booking_id = ?", b.id);
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE bookings SET status = 'quote_requested', mode = 'manual' WHERE id = ? AND status = 'unassigned' AND provider_id IS NULL", b.id),
    // The provider's own confirmation, taken by staff, stands in for answering the request in the portal.
    stmt(ctx.db, "INSERT INTO booking_offers (id, booking_id, provider_id, listing_id, rank, unit_price_pence, status, source, offered_at, responded_at) VALUES (?,?,?,?,?,NULL,'accepted','staff',?,?) ON CONFLICT(booking_id, provider_id) DO UPDATE SET status = 'accepted', listing_id = excluded.listing_id, source = 'staff', responded_at = excluded.responded_at",
      newId("off"), b.id, cand.provider_id, cand.listing_id, (last?.r ?? 0) + 1, ctx.now, ctx.now),
  ]);
  const [fresh, offer] = await Promise.all([getRow(ctx, b.id), one<OfferRow>(ctx.db, "SELECT * FROM booking_offers WHERE booking_id = ? AND provider_id = ?", b.id, cand.provider_id)]);
  if (!fresh || !offer) throw conflict("This booking was updated elsewhere. Refresh and try again.");
  const res = await sendQuote(ctx, fresh, offer, { booking_id: b.id, labour_pence: input.labour_pence, materials_pence: input.materials_pence, note: input.note, duration_minutes: input.duration_minutes, available: true, arrival_minutes: input.arrival_minutes })
    .catch(async (e) => {
      // Nothing was published, so the provider isn't left looking as if they had quoted.
      await run(ctx.db, "UPDATE booking_offers SET status = 'withdrawn', responded_at = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM booking_revisions r WHERE r.booking_id = ? AND r.provider_id = ? AND r.status = 'proposed')", ctx.now, offer.id, b!.id, offer.provider_id);
      await advanceOffers(ctx, b!.id);
      throw e;
    });
  await ctx.db.batch([
    auditStmt(ctx, "booking.quote_recorded", "booking", b.id, input.reason, { provider: cand.provider_id, revision: res.id, total }),
    eventStmt(ctx, "booking", b.id, "staff_quote", `Quote of £${(total / 100).toFixed(2)} recorded for ${cand.display_name}: ${input.reason}`),
    notifyStmt(ctx, cand.provider_id, "Quote recorded for you", `SoConvenient recorded your quote of £${(total / 100).toFixed(2)} for booking ${b.ref} and shared it with the customer. Keep the time free, or change or withdraw it here.`, `/provider/jobs/${b.id}`, "booking.quote"),
  ]);
  return res;
}

/**
 * Take a job away from its provider before work starts (they've dropped out, or staff need to replace them) and
 * return it to our team to allocate again. A paid customer is never asked to pay more without choosing to: a set-price
 * replacement must cost no more than the agreed price, and a lower price is refunded.
 */
export async function staffReleaseProvider(ctx: Ctx, input: { booking_id: string; reason: string; listing_id: string | null }) {
  const b = await getRow(ctx, input.booking_id);
  if (!b) throw notFound();
  await releaseProvider(ctx, b, input.reason, true);
  if (input.listing_id) {
    const res = await staffAssign(ctx, { booking_id: b.id, listing_ids: [input.listing_id], reason: input.reason }).catch((e) => {
      if (e instanceof AppError) return { sent: 0, skipped: [e.message] };
      throw e;
    });
    return { released: true, ...res };
  }
  await alertUnassigned(ctx, b);
  return { released: true, sent: 0, skipped: [] as string[] };
}

async function releaseProvider(ctx: Ctx, b: BookingRow, reason: string, byStaff: boolean) {
  if (!b.provider_id || !["accepted", "confirmed", "en_route"].includes(b.status)) throw conflict("Only a booking whose provider hasn't started work can be reassigned.");
  if (b.transfer_status === "transferred") throw conflict("The provider has already been paid for this booking.");
  const paid = b.paid_pence > 0;
  const cap = b.pricing_type === "quote" ? null : paid ? b.unit_price_pence : b.max_price_pence;
  const changed = await run(ctx.db,
    `UPDATE bookings SET provider_id = NULL, listing_id = NULL, status = 'unassigned', mode = 'manual', max_price_pence = ?, accepted_at = NULL, started_at = NULL,
      unit_price_pence = NULL, labour_pence = NULL, materials_pence = 0, total_pence = NULL, commission_pence = NULL, entitlement_pence = NULL
     WHERE id = ? AND provider_id = ? AND status = ?`, cap, b.id, b.provider_id, b.status);
  if (!changed) throw conflict("This booking was updated elsewhere. Refresh and try again.");
  const name = (await one<{ display_name: string }>(ctx.db, "SELECT display_name FROM provider_profiles WHERE user_id = ?", b.provider_id))?.display_name ?? "the provider";
  const later = paid ? " You won't be asked to pay more unless you choose a higher quote, and any saving is refunded." : "";
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE booking_offers SET status = 'withdrawn', responded_at = ? WHERE booking_id = ? AND provider_id = ?", ctx.now, b.id, b.provider_id),
    stmt(ctx.db, "UPDATE booking_revisions SET status = 'superseded', responded_at = ? WHERE booking_id = ? AND status = 'proposed'", ctx.now, b.id),
    stmt(ctx.db, "DELETE FROM locations WHERE entity_type = 'booking' AND entity_id = ?", b.id),
    eventStmt(ctx, "booking", b.id, byStaff ? "provider_released" : "replacement_declined", byStaff ? `Released ${name}: ${reason}` : null),
    ...(byStaff ? [auditStmt(ctx, "booking.release", "booking", b.id, reason, { provider: b.provider_id })] : []),
    notifyStmt(ctx, b.provider_id, "Booking reassigned", byStaff ? `SoConvenient has taken booking ${b.ref} off your calendar: ${reason}` : `The customer chose a different provider for booking ${b.ref}, so it has been taken off your calendar.`, "/provider/jobs", "booking.cancelled"),
    notifyStmt(ctx, b.customer_id, "We're arranging a different provider", byStaff ? `Your provider can no longer do booking ${b.ref}, so our team is arranging someone else.${later}` : `Our team is finding someone else for booking ${b.ref}. You'll be asked to approve them before anything goes ahead.${later}`, `/account/bookings/${b.id}`),
  ]);
}

export async function staffCancelBooking(ctx: Ctx, input: { booking_id: string; reason: string }) {
  const b = await getRow(ctx, input.booking_id);
  if (!b) throw notFound();
  if (b.transfer_status === "transferred") throw conflict("The provider has already been paid for this booking. Use a refund instead.");
  await doCancel(ctx, b, input.reason, ["matching", "unassigned", "quote_requested", "quoted", "accepted", "confirmed", "en_route", "in_progress", "disputed"]);
  await ctx.db.batch([
    auditStmt(ctx, "booking.cancel", "booking", b.id, input.reason),
    stmt(ctx.db, "UPDATE support_cases SET status = 'resolved', resolution = ?, resolved_at = ?, updated_at = ? WHERE entity_type = 'booking' AND entity_id = ? AND kind = 'dispute' AND status != 'resolved'", `Booking cancelled: ${input.reason}`, ctx.now, ctx.now, b.id),
  ]);
  return {};
}

/** Lower the agreed total by a refund amount, keeping labour and materials in proportion, and record the revision. */
async function reduceTotalStmts(ctx: Ctx, b: BookingRow, refundPence: number, reason: string) {
  const settings = await getSettings(ctx.db);
  const total = b.total_pence ?? 0;
  const newTotal = total - refundPence;
  const labour = total > 0 ? Math.floor(((b.labour_pence ?? 0) * newTotal + Math.floor(total / 2)) / total) : 0;
  const split = serviceSplit(Math.min(labour, newTotal), Math.max(0, newTotal - labour), settings.commission_on_materials === "yes");
  return [
    stmt(ctx.db, "UPDATE bookings SET labour_pence = ?, materials_pence = ?, total_pence = ?, commission_pence = ?, entitlement_pence = ? WHERE id = ?", Math.min(labour, newTotal), Math.max(0, newTotal - labour), split.totalPence, split.commissionPence, split.entitlementPence, b.id),
    stmt(ctx.db, "INSERT INTO booking_revisions (id, booking_id, provider_id, kind, labour_pence, materials_pence, note, status, created_at, responded_at) VALUES (?,?,?,'change',?,?,?,'accepted',?,?)",
      newId("rev"), b.id, b.provider_id!, Math.min(labour, newTotal), Math.max(0, newTotal - labour), `Staff adjustment: ${reason}`, ctx.now, ctx.now),
  ];
}

export async function staffRefundBooking(ctx: Ctx, input: { booking_id: string; amount_pence: number; reason: string; idem_key: string }) {
  const b = await getRow(ctx, input.booking_id);
  if (!b || !b.provider_id) throw notFound();
  // A repeated request (double-click, retry) reports the original outcome before anything else is checked.
  const prior = await one(ctx.db, "SELECT 1 FROM audit_log WHERE action = 'booking.refund' AND entity_id = ? AND meta LIKE ? ESCAPE '\\'", b.id, like(`"idem":"${input.idem_key}"`));
  if (prior) return { duplicate: true };
  // A cancelled booking is refunded in full automatically; staff only step in when that refund did not go through.
  const cancelled = b.status === "cancelled";
  if (cancelled) {
    const held = b.paid_pence + b.tip_pence - b.refunded_pence;
    if (held <= 0) throw conflict("This cancelled booking has already been refunded in full.");
    if (input.amount_pence > held) throw bad("The refund exceeds what is still held for this booking.", { amount_gbp: "Too high." });
  } else {
    const netPaid = b.paid_pence - Math.min(b.refunded_pence, b.paid_pence);
    if (input.amount_pence > netPaid || input.amount_pence > (b.total_pence ?? 0)) throw bad("The refund exceeds what the customer has paid for the service.", { amount_gbp: "Too high." });
  }
  // Money first: the agreed total only drops by what Stripe actually returned, so a failed refund never distorts the books.
  const res = await refundEntity(ctx, "booking", b.id, input.amount_pence, input.reason, `staff:${input.idem_key}`, ctx.user!.id);
  if (res.refundedPence > 0) {
    await ctx.db.batch([
      ...(cancelled ? [] : await reduceTotalStmts(ctx, b, res.refundedPence, input.reason)),
      auditStmt(ctx, "booking.refund", "booking", b.id, input.reason, { amount: res.refundedPence, idem: input.idem_key }),
    ]);
  }
  if (!res.complete) {
    await audit(ctx, "booking.refund_failed", "booking", b.id, input.reason, { requested: input.amount_pence, refunded: res.refundedPence });
    throw new AppError(502, "Stripe did not complete the refund. It has been logged as an exception — check the transactions page before retrying.");
  }
  await notifyStmt(ctx, b.customer_id, "Refund issued", `A refund was issued for booking ${b.ref}.`, `/account/bookings/${b.id}`, "payment.refunded").run();
  return {};
}

export async function staffResolveDispute(ctx: Ctx, input: { booking_id: string; outcome: "resume" | "complete" | "cancel"; refund_pence: number | null; reason: string }) {
  const b = await getRow(ctx, input.booking_id);
  if (!b) throw notFound();
  if (b.status !== "disputed") throw conflict("This booking isn't under review.");
  if (input.outcome === "cancel") return staffCancelBooking(ctx, { booking_id: b.id, reason: input.reason });
  const refund = input.refund_pence ?? 0;
  const netPaid = b.paid_pence - Math.min(b.refunded_pence, b.paid_pence);
  if (refund > netPaid || refund > (b.total_pence ?? 0)) throw bad("The refund exceeds what the customer has paid.", { refund_gbp: "Too high." });
  const to = input.outcome === "complete" ? "completed" : (b.status_before_dispute ?? "confirmed");
  const changed = await run(ctx.db, "UPDATE bookings SET status = ?, status_before_dispute = NULL, completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, ?) ELSE completed_at END WHERE id = ? AND status = 'disputed'", to, to, ctx.now, b.id);
  if (!changed) throw conflict("This booking was updated elsewhere.");
  // The status change above admits one caller per review, so the key only has to be unique per review of this booking.
  const refunded = refund > 0 ? (await refundEntity(ctx, "booking", b.id, refund, input.reason, `dispute:${b.id}:${ctx.now}`, ctx.user!.id)).refundedPence : 0;
  await ctx.db.batch([
    ...(refunded > 0 ? await reduceTotalStmts(ctx, b, refunded, input.reason) : []),
    eventStmt(ctx, "booking", b.id, "dispute_resolved", input.reason),
    auditStmt(ctx, "booking.resolve_dispute", "booking", b.id, input.reason, { outcome: input.outcome, refund_requested: refund, refunded }),
    stmt(ctx.db, "UPDATE support_cases SET status = 'resolved', resolution = ?, resolved_at = ?, updated_at = ? WHERE entity_type = 'booking' AND entity_id = ? AND kind = 'dispute' AND status != 'resolved'", input.reason, ctx.now, ctx.now, b.id),
    notifyStmt(ctx, b.customer_id, "Review complete", `SoConvenient has reviewed booking ${b.ref}: ${input.reason}`, `/account/bookings/${b.id}`),
    ...(b.provider_id ? [notifyStmt(ctx, b.provider_id, "Review complete", `SoConvenient has reviewed booking ${b.ref}: ${input.reason}`, `/provider/jobs/${b.id}`)] : []),
  ]);
  if (input.outcome === "complete") {
    await run(ctx.db, "UPDATE bookings SET customer_confirmed_at = COALESCE(customer_confirmed_at, ?) WHERE id = ?", ctx.now, b.id);
    await settleBooking(ctx, b.id);
  }
  return { refundedPence: refunded, refundIncomplete: refunded < refund };
}

/** Confirm completion on the customer's behalf (e.g. customer unresponsive), with an audited reason. */
export async function staffConfirmCompletion(ctx: Ctx, input: { booking_id: string; reason: string }) {
  const b = await getRow(ctx, input.booking_id);
  if (!b) throw notFound();
  if (b.status !== "completed") throw conflict("The provider hasn't marked this work as completed.");
  const result = await confirmAndSettle(ctx, b, `Confirmed by SoConvenient: ${input.reason}`);
  await auditStmt(ctx, "booking.confirm_completion", "booking", b.id, input.reason).run();
  return result;
}

export async function staffRetryTransfer(ctx: Ctx, input: { booking_id: string }) {
  const result = await settleBooking(ctx, input.booking_id);
  await auditStmt(ctx, "booking.retry_transfer", "booking", input.booking_id, null, result).run();
  return result;
}

// Reads ---------------------------------------------------------------------------
export type BookingViewer = "customer" | "provider" | "offered" | "staff";

/** Timeline entries about how a provider was found. Their notes can name one, so only staff see those. */
const MATCHING_EVENTS = ["provider_assigned", "staff_offered", "offer_declined", "offer_expired", "quote_sent", "quote_declined", "unassigned", "rematch_requested", "staff_quote", "provider_released"];

/** Quotes the customer can compare: price, promise and track record, with the provider shown only as a letter. */
async function comparableQuotes(ctx: Ctx, b: BookingRow, settings: Settings) {
  const rows = await all<{ id: string; provider_id: string; status: string; labour_pence: number; materials_pence: number; note: string | null; created_at: number; arrival_minutes: number | null; duration_minutes: number | null; rating: number | null; review_count: number; completed: number }>(
    ctx.db,
    `SELECT r.id, r.provider_id, r.status, r.labour_pence, r.materials_pence, r.note, r.created_at, r.arrival_minutes, r.duration_minutes,
      (SELECT AVG(rating) FROM reviews v WHERE v.provider_id = r.provider_id AND v.status = 'published') AS rating,
      (SELECT COUNT(*) FROM reviews v WHERE v.provider_id = r.provider_id AND v.status = 'published') AS review_count,
      (SELECT COUNT(*) FROM bookings k WHERE k.provider_id = r.provider_id AND k.status = 'completed') AS completed
     FROM booking_revisions r WHERE r.booking_id = ? AND r.kind = 'quote' ORDER BY r.created_at, r.rowid`, b.id);
  // Letters follow the order providers first quoted, so a revised or declined quote never renames the others.
  const order = [...new Set(rows.map((q) => q.provider_id))];
  return rows.filter((q) => q.status === "proposed").map(({ provider_id, status: _status, ...q }) => ({
    ...q, label: `Provider ${String.fromCharCode(65 + (order.indexOf(provider_id) % 26))}`,
    valid_until: b.timing === "asap" ? q.created_at + asapQuoteMs(settings) : b.start_at,
  })).sort((x, y) => x.labour_pence + x.materials_pence - (y.labour_pence + y.materials_pence));
}

export async function getBooking(ctx: Ctx, id: string) {
  const user = ctx.user!;
  await expireStaleBookings(ctx, id);
  const b = await getRow(ctx, id);
  if (!b) throw notFound();
  const offer = await one<{ id: string; status: string; expires_at: number | null; unit_price_pence: number | null; listing_id: string }>(
    ctx.db, "SELECT id, status, expires_at, unit_price_pence, listing_id FROM booking_offers WHERE booking_id = ? AND provider_id = ?", id, user.id);
  let viewer: BookingViewer;
  if (b.customer_id === user.id) viewer = "customer";
  else if (b.provider_id === user.id) viewer = "provider";
  else if (can(user, "bookings.view")) viewer = "staff";
  else if (offer && isOpen(b) && (offer.status === "accepted" || (offer.status === "pending" && (offer.expires_at ?? 0) > ctx.now))) viewer = "offered";
  else throw notFound(); // never reveal that a booking exists to unrelated users
  const full = viewer !== "offered";
  const working = viewer === "provider" || viewer === "offered";
  const settings = await getSettings(ctx.db);
  const [customer, trader, contact, listing, category, revisions, quotes, rawEvents, review, photos, payments, offers, cases, location] = await Promise.all([
    one<{ name: string; phone: string | null; account_type: string; business_name: string | null }>(ctx.db, "SELECT name, phone, account_type, business_name FROM users WHERE id = ?", b.customer_id),
    // A customer learns who the provider is once they have confirmed the job, and keeps that record if they paid.
    viewer === "staff" || (viewer === "customer" && (b.status !== "cancelled" || b.paid_pence > 0)) ? traderDetails(ctx, b.provider_id) : null,
    viewer === "staff" && b.provider_id && can(user, "providers.contact") ? one<{ phone: string }>(ctx.db, "SELECT phone FROM provider_profiles WHERE user_id = ?", b.provider_id) : null,
    viewer === "customer" ? null : one<{ id: string; title: string; duration_minutes: number }>(ctx.db, "SELECT id, title, duration_minutes FROM listings WHERE id = ?", b.listing_id ?? offer?.listing_id ?? ""),
    one<{ name: string; slug: string }>(ctx.db, "SELECT name, slug FROM categories WHERE id = ?", b.category_id),
    // Staff see every quote and who sent it; a provider only their own; a customer those of the provider they chose.
    all<{ id: string; kind: string; labour_pence: number; materials_pence: number; note: string | null; status: string; created_at: number; arrival_minutes: number | null; duration_minutes: number | null; provider: string | null }>(
      ctx.db,
      `SELECT r.id, r.kind, r.labour_pence, r.materials_pence, r.note, r.status, r.created_at, r.arrival_minutes, r.duration_minutes, ${viewer === "staff" ? "p.display_name" : "NULL"} AS provider
       FROM booking_revisions r JOIN provider_profiles p ON p.user_id = r.provider_id WHERE r.booking_id = ? ${viewer === "staff" ? "" : "AND r.provider_id = ?"} ORDER BY r.created_at DESC, r.rowid DESC`,
      id, ...(viewer === "staff" ? [] : [viewer === "customer" ? (b.provider_id ?? "") : user.id])),
    viewer === "customer" && isOpen(b) ? comparableQuotes(ctx, b, settings) : [],
    full ? all<{ type: string; note: string | null; created_at: number; actor: string | null; actor_id: string | null; staff: number }>(ctx.db, "SELECT e.type, e.note, e.created_at, u.name AS actor, e.actor_id, EXISTS (SELECT 1 FROM user_roles x WHERE x.user_id = e.actor_id) AS staff FROM events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.entity_type = 'booking' AND e.entity_id = ? ORDER BY e.created_at, e.rowid", id) : [],
    one<{ id: string; rating: number; body: string | null; status: string; created_at: number; reported_at: number | null }>(ctx.db, "SELECT id, rating, body, status, created_at, reported_at FROM reviews WHERE booking_id = ?", id),
    all<{ key: string; purpose: string }>(ctx.db, `SELECT key, purpose FROM uploads WHERE entity_type = 'booking' AND entity_id = ? ${full ? "" : "AND purpose = 'booking_photo'"} ORDER BY created_at`, id),
    viewer === "customer" || viewer === "staff" ? all<{ id: string; kind: string; amount_pence: number; tip_pence: number; status: string; refunded_pence: number; created_at: number; paid_at: number | null }>(ctx.db, "SELECT id, kind, amount_pence, tip_pence, status, refunded_pence, created_at, paid_at FROM payments WHERE entity_type = 'booking' AND entity_id = ? AND status != 'expired' ORDER BY created_at", id) : [],
    viewer === "staff" ? all<{ id: string; status: string; rank: number; unit_price_pence: number | null; expires_at: number | null; display_name: string; listing_id: string; source: string; quote_pence: number | null }>(
      ctx.db,
      `SELECT o.id, o.status, o.rank, o.unit_price_pence, o.expires_at, p.display_name, o.listing_id, o.source,
        (SELECT r.labour_pence + r.materials_pence FROM booking_revisions r WHERE r.booking_id = o.booking_id AND r.provider_id = o.provider_id AND r.kind = 'quote' AND r.status IN ('proposed','accepted') ORDER BY r.created_at DESC LIMIT 1) AS quote_pence
       FROM booking_offers o JOIN provider_profiles p ON p.user_id = o.provider_id WHERE o.booking_id = ? ORDER BY o.rank`, id) : [],
    full ? all<{ id: string; ref: string; status: string; kind: string }>(ctx.db, `SELECT id, ref, status, kind FROM support_cases WHERE entity_type = 'booking' AND entity_id = ? ${viewer === "staff" ? "" : "AND user_id = ?"}`, ...(viewer === "staff" ? [id] : [id, user.id])) : [],
    full ? one<{ lat: number; lng: number; accuracy: number | null; recorded_at: number; sharing: number }>(ctx.db, "SELECT lat, lng, accuracy, recorded_at, sharing FROM locations WHERE entity_type = 'booking' AND entity_id = ?", id) : null,
  ]);
  // Staff see the whole timeline with names. The customer sees every step but not who was asked; the provider who got
  // the job doesn't see who else was.
  const events = rawEvents
    .filter((e) => (viewer !== "provider" || !MATCHING_EVENTS.includes(e.type) || e.actor_id === user.id) && (viewer === "staff" || e.type !== "staff_quote"))
    .map(({ actor_id, staff, ...e }) => viewer === "staff" ? e : {
      ...e, note: MATCHING_EVENTS.includes(e.type) ? null : e.note,
      actor: !actor_id ? null : actor_id === user.id ? "You" : actor_id === b.customer_id ? e.actor : staff ? "SoConvenient" : actor_id === b.provider_id ? "Your provider" : "A provider",
    });
  const split = b.total_pence != null ? netSplit(b, settings.commission_on_materials === "yes") : null;
  const paid = b.paid_pence > 0 && b.status !== "cancelled";
  return {
    viewer,
    booking: {
      id: b.id, ref: b.ref, status: b.status, payment_status: b.payment_status, transfer_status: viewer === "customer" ? null : b.transfer_status,
      transfer_hold_reason: (viewer === "provider" || viewer === "staff") && b.transfer_status === "blocked" ? b.transfer_hold_reason : null, mode: viewer === "staff" ? b.mode : null, timing: b.timing, urgent: b.urgent === 1,
      start_at: b.start_at, end_at: b.end_at, hours_x2: b.hours_x2, description: b.description, pricing_type: b.pricing_type,
      unit_price_pence: b.unit_price_pence ?? (working ? offer?.unit_price_pence : null) ?? null, labour_pence: b.labour_pence, materials_pence: b.materials_pence, total_pence: b.total_pence,
      commission_pence: viewer === "customer" ? null : b.commission_pence, entitlement_pence: viewer === "customer" ? null : b.entitlement_pence,
      tip_pence: b.tip_pence, paid_pence: b.paid_pence, refunded_pence: b.refunded_pence, due_pence: bookingDue(b), max_price_pence: working || b.provider_id ? null : b.max_price_pence,
      cancel_reason: b.cancel_reason, created_at: b.created_at, completed_at: b.completed_at, customer_confirmed_at: b.customer_confirmed_at, category_id: b.category_id,
      // The street address is shared with the provider only once they are assigned.
      address: full ? { line1: b.addr_line1, line2: b.addr_line2, city: b.addr_city, postcode: b.addr_postcode, notes: b.addr_notes, lat: b.addr_lat, lng: b.addr_lng } : null,
      area: `${b.addr_city}, ${b.addr_outward}`,
    },
    // A provider gets the customer's number only once the job is paid for, so arrangements stay on SoConvenient until then.
    customer: viewer === "customer" ? null : { name: full ? customer!.name : customer!.name.split(" ")[0], phone: viewer === "staff" || (viewer === "provider" && paid) ? customer!.phone : null, business_name: full ? customer!.business_name : null },
    provider: trader ? { ...trader, phone: contact?.phone ?? null, user_id: viewer === "staff" ? b.provider_id : null } : null,
    listing, category: category?.name ?? "", categorySlug: category?.slug ?? "", revisions, quotes, events, review, photos, payments, offers,
    myOffer: working ? offer : null,
    cases, location: location?.sharing ? location : null,
    providerNet: viewer === "provider" || viewer === "staff" ? split : null,
    canMessage: full && Boolean(b.provider_id),
    tipsEnabled: settings.tips_enabled, materialsAllowed: settings.commission_on_materials != null,
    paymentsOpen: servicesReadiness(ctx.env, settings).ok,
    now: ctx.now,
  };
}

export async function listCustomerBookings(ctx: Ctx, input: { page?: number | null }) {
  const pg = page(input, 20);
  const items = await all<{ id: string; ref: string; status: string; payment_status: string; start_at: number; timing: string; urgent: number; pricing_type: string | null; total_pence: number | null; category: string; quotes: number }>(
    ctx.db,
    `SELECT b.id, b.ref, CASE WHEN b.status = 'accepted' AND b.paid_pence > 0 THEN 'awaiting_approval' ELSE b.status END AS status, b.payment_status, b.start_at, b.timing, b.urgent, b.pricing_type, b.total_pence, c.name AS category,
      (SELECT COUNT(*) FROM booking_revisions r WHERE r.booking_id = b.id AND r.kind = 'quote' AND r.status = 'proposed') AS quotes
     FROM bookings b JOIN categories c ON c.id = b.category_id
     WHERE b.customer_id = ? ORDER BY b.created_at DESC LIMIT ? OFFSET ?`,
    ctx.user!.id, pg.limit + 1, pg.offset,
  );
  return { items: items.slice(0, pg.limit), page: pg.page, hasMore: items.length > pg.limit };
}

export async function listProviderJobs(ctx: Ctx) {
  const user = ctx.user!;
  await expireStaleBookings(ctx);
  const [offers, quoted, active, past] = await Promise.all([
    all<{ offer_id: string; booking_id: string; expires_at: number; unit_price_pence: number | null; title: string; pricing_type: string; start_at: number; timing: string; urgent: number; hours_x2: number | null; area: string; description: string }>(
      ctx.db,
      `SELECT o.id AS offer_id, b.id AS booking_id, o.expires_at, o.unit_price_pence, c.name AS title, b.pricing_type, b.start_at, b.timing, b.urgent, b.hours_x2, b.addr_city || ', ' || b.addr_outward AS area, substr(b.description, 1, 240) AS description
       FROM booking_offers o JOIN bookings b ON b.id = o.booking_id JOIN categories c ON c.id = b.category_id
       WHERE o.provider_id = ? AND o.status = 'pending' AND o.expires_at > ? AND b.status IN ('matching','quote_requested','quoted') AND b.provider_id IS NULL ORDER BY b.urgent DESC, o.expires_at`,
      user.id, ctx.now),
    // Quotes waiting for the customer to decide. No amount means they declined it and a different price can be sent.
    all<{ booking_id: string; ref: string; title: string; start_at: number; timing: string; urgent: number; area: string; quote_pence: number | null }>(
      ctx.db,
      `SELECT b.id AS booking_id, b.ref, c.name AS title, b.start_at, b.timing, b.urgent, b.addr_city || ', ' || b.addr_outward AS area,
        (SELECT r.labour_pence + r.materials_pence FROM booking_revisions r WHERE r.booking_id = b.id AND r.provider_id = o.provider_id AND r.status = 'proposed') AS quote_pence
       FROM booking_offers o JOIN bookings b ON b.id = o.booking_id JOIN categories c ON c.id = b.category_id
       WHERE o.provider_id = ? AND o.status = 'accepted' AND b.provider_id IS NULL AND b.status IN ('quote_requested','quoted') ORDER BY b.start_at LIMIT 100`,
      user.id),
    all<{ id: string; ref: string; status: string; payment_status: string; start_at: number; end_at: number; timing: string; urgent: number; total_pence: number | null; title: string | null; customer: string; area: string }>(
      ctx.db,
      `SELECT b.id, b.ref, b.status, b.payment_status, b.start_at, b.end_at, b.timing, b.urgent, b.total_pence, c.name AS title, u.name AS customer, b.addr_city || ', ' || b.addr_postcode AS area
       FROM bookings b JOIN users u ON u.id = b.customer_id JOIN categories c ON c.id = b.category_id
       WHERE b.provider_id = ? AND b.status IN ('accepted','confirmed','en_route','in_progress','disputed') ORDER BY b.start_at LIMIT 200`,
      user.id),
    all<{ id: string; ref: string; status: string; start_at: number; total_pence: number | null; title: string | null; customer: string; transfer_status: string }>(
      ctx.db,
      `SELECT b.id, b.ref, b.status, b.start_at, b.total_pence, c.name AS title, u.name AS customer, b.transfer_status
       FROM bookings b JOIN users u ON u.id = b.customer_id JOIN categories c ON c.id = b.category_id
       WHERE b.provider_id = ? AND b.status IN ('completed','cancelled') ORDER BY b.start_at DESC LIMIT 100`,
      user.id),
  ]);
  return { offers, quoted, active, past, now: ctx.now };
}

/** Earnings computed only from real bookings, payments and transfers. */
export async function providerEarnings(ctx: Ctx) {
  const user = ctx.user!;
  const settings = await getSettings(ctx.db);
  const rows = await all<BookingRow & { title: string | null; transfer_amount: number | null; transfer_reversed: number | null; transfer_state: string | null; transfer_error: string | null; transfer_at: number | null }>(
    ctx.db,
    `SELECT b.*, l.title, t.amount_pence AS transfer_amount, t.reversed_pence AS transfer_reversed, t.status AS transfer_state, t.error AS transfer_error, t.updated_at AS transfer_at
     FROM bookings b LEFT JOIN listings l ON l.id = b.listing_id LEFT JOIN transfers t ON t.booking_id = b.id
     WHERE b.provider_id = ? AND b.paid_pence > 0 ORDER BY b.created_at DESC LIMIT 300`,
    user.id,
  );
  const hold = await one<{ payout_hold_reason: string | null; payout_hold_at: number | null }>(ctx.db, "SELECT payout_hold_reason, payout_hold_at FROM provider_profiles WHERE user_id = ?", user.id);
  const totals = { gross: 0, commission: 0, entitlement: 0, tips: 0, transferred: 0, awaiting: 0, refunded: 0 };
  const items = rows.map((b) => {
    const split = netSplit(b, settings.commission_on_materials === "yes");
    const cancelled = b.status === "cancelled";
    const transferred = b.transfer_state === "succeeded" ? (b.transfer_amount ?? 0) - (b.transfer_reversed ?? 0) : 0;
    if (!cancelled) {
      totals.gross += split.net;
      totals.commission += split.commission;
      totals.entitlement += split.entitlement;
      totals.tips += split.tip;
      totals.transferred += transferred;
      if (b.transfer_state !== "succeeded") totals.awaiting += split.transfer;
    }
    totals.refunded += b.refunded_pence;
    return {
      id: b.id, ref: b.ref, title: b.title, status: b.status, payment_status: b.payment_status, transfer_status: b.transfer_status, start_at: b.start_at, completed_at: b.completed_at,
      customer_confirmed_at: b.customer_confirmed_at, gross: cancelled ? 0 : split.net, commission: cancelled ? 0 : split.commission, entitlement: cancelled ? 0 : split.entitlement, tip: cancelled ? 0 : split.tip,
      refunded: b.refunded_pence, transferred, transfer_error: b.transfer_state === "failed" ? b.transfer_error : null, transfer_at: b.transfer_state === "succeeded" ? b.transfer_at : null,
      // Why this payout is on hold, exactly as recorded when it was held.
      hold_reason: b.transfer_status === "blocked" ? b.transfer_hold_reason : null,
    };
  });
  // A hold staff have placed on all of this provider's payouts, with the reason they gave.
  const payoutHold = hold?.payout_hold_reason ? { reason: hold.payout_hold_reason, since: hold.payout_hold_at } : null;
  return { totals, items, payoutHold };
}

export async function staffListBookings(ctx: Ctx, input: { status?: string | null; q?: string | null; page?: number | null }) {
  requireCap(ctx, "bookings.view");
  const pg = page(input, 25);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (input.status === "exceptions") where.push("(b.status IN ('unassigned','disputed') OR b.transfer_status = 'blocked')");
  else if (input.status === "open") where.push("b.status IN ('matching','unassigned','quote_requested','quoted')");
  else if (input.status === "upcoming") where.push("b.status IN ('confirmed','en_route','in_progress')");
  else if (input.status === "refunded") where.push("b.refunded_pence > 0");
  else if (input.status) {
    where.push("b.status = ?");
    args.push(input.status);
  }
  if (input.q) {
    where.push("(b.ref LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR p.display_name LIKE ? ESCAPE '\\')");
    const t = like(input.q.slice(0, 80));
    args.push(t, t, t, t);
  }
  const items = await all<{ id: string; ref: string; status: string; payment_status: string; transfer_status: string; transfer_hold_reason: string | null; start_at: number; timing: string; urgent: number; pricing_type: string | null; total_pence: number | null; commission_pence: number | null; refunded_pence: number; customer: string; provider: string | null; category: string; created_at: number; quotes: number }>(
    ctx.db,
    `SELECT b.id, b.ref, b.status, b.payment_status, b.transfer_status, b.transfer_hold_reason, b.start_at, b.timing, b.urgent, b.pricing_type, b.total_pence, b.commission_pence, b.refunded_pence,
      u.name AS customer, p.display_name AS provider, c.name AS category, b.created_at,
      (SELECT COUNT(*) FROM booking_revisions r WHERE r.booking_id = b.id AND r.kind = 'quote' AND r.status = 'proposed') AS quotes
     FROM bookings b JOIN users u ON u.id = b.customer_id JOIN categories c ON c.id = b.category_id LEFT JOIN provider_profiles p ON p.user_id = b.provider_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${input.status === "open" || input.status === "exceptions" ? "b.urgent DESC, b.created_at" : input.status === "upcoming" ? "b.start_at" : "b.created_at DESC"} LIMIT ? OFFSET ?`,
    ...args, pg.limit + 1, pg.offset,
  );
  return { items: items.slice(0, pg.limit), page: pg.page, hasMore: items.length > pg.limit };
}

/**
 * Providers staff could offer this booking to, available ones first: for an open request, or to replace the provider
 * of one that hasn't started. A paid job can't be handed to someone dearer than the agreed price. With `basis: "quote"`,
 * everyone approved for the service, for asking quotes or recording one (`includeAsked` keeps those already asked).
 */
export async function staffCandidates(ctx: Ctx, bookingId: string, opts: { basis?: "quote"; includeAsked?: boolean } = {}) {
  requireCap(ctx, "bookings.view");
  const b = await getRow(ctx, bookingId);
  if (!b) return [];
  const replacing = b.provider_id != null && ["accepted", "confirmed", "en_route"].includes(b.status) && b.transfer_status !== "transferred";
  if (!isOpen(b) && !(replacing && !opts.basis)) return [];
  const req = matchRequest(ctx, b);
  if (req.startAt < ctx.now) return [];
  const asked = opts.includeAsked ? [] : await all<{ provider_id: string }>(ctx.db, "SELECT provider_id FROM booking_offers WHERE booking_id = ? AND (status = 'accepted' OR (status = 'pending' AND expires_at > ?))", b.id, ctx.now);
  const basis = opts.basis ?? b.pricing_type;
  const cap = basis === "quote" ? null : replacing && b.paid_pence > 0 ? b.unit_price_pence : b.max_price_pence;
  return findCandidates(ctx, req, { categoryId: b.category_id, basis, maxPricePence: cap, anyHours: true, excludeProviders: [b.customer_id, ...(b.provider_id ? [b.provider_id] : []), ...asked.map((a) => a.provider_id)] });
}

/**
 * Staff search: approved providers who could do a service in an area, free at a given time (or now), with their
 * prices, and contact details for staff allowed to see them. Providers with a booking or time off at that moment are left out.
 */
export async function staffFindProviders(ctx: Ctx, input: { category_id: string; postcode: string; date: string | null; time: string | null }) {
  requireCap(ctx, "bookings.view");
  const geo = await lookupPostcode(ctx, input.postcode);
  let startAt = ctx.now;
  if (input.date) {
    const minutes = input.time ? parseMinutes(input.time) : null;
    const ms = minutes != null ? londonToMs(input.date, minutes) : null;
    if (ms == null) throw bad("Choose a date and a start time.", { time: "Choose a time." });
    startAt = ms;
  }
  const timing = input.date ? "scheduled" : "asap";
  const found = await findCandidates(ctx, { outward: geo.outward, lat: geo.lat, lng: geo.lng, startAt, timing, urgent: false, hoursX2: null }, { categoryId: input.category_id, basis: "quote", anyHours: true });
  if (!found.length) return { providers: [], postcode: geo.postcode, startAt, timing, canContact: false };
  const ids = found.map((f) => f.provider_id);
  const marks = ids.map(() => "?").join(",");
  const [listings, contacts] = await Promise.all([
    all<{ id: string; provider_id: string; title: string; pricing_type: string; price_pence: number | null; urgent_price_pence: number | null; urgent_available: number }>(
      ctx.db,
      `SELECT l.id, l.provider_id, l.title, l.pricing_type, l.price_pence, l.urgent_price_pence, l.urgent_available FROM listings l JOIN categories c ON c.id = l.category_id
       WHERE l.status = 'published' AND l.provider_id IN (${marks}) AND (c.id = ? OR c.parent_id = ?) ORDER BY l.price_pence`, ...ids, input.category_id, input.category_id),
    all<{ user_id: string; phone: string; email: string; online: number; completed: number }>(
      ctx.db,
      `SELECT p.user_id, p.phone, u.email, p.online, (SELECT COUNT(*) FROM bookings k WHERE k.provider_id = p.user_id AND k.status = 'completed') AS completed
       FROM provider_profiles p JOIN users u ON u.id = p.user_id WHERE p.user_id IN (${marks})`, ...ids),
  ]);
  const contact = new Map(contacts.map((c) => [c.user_id, c]));
  const canContact = can(ctx.user, "providers.contact");
  return {
    postcode: geo.postcode, startAt, timing, canContact,
    providers: found.map((f) => ({
      provider_id: f.provider_id, display_name: f.display_name, rating: f.rating, miles: f.miles, available: f.available,
      phone: canContact ? contact.get(f.provider_id)?.phone ?? null : null, email: canContact ? contact.get(f.provider_id)?.email ?? null : null, online: contact.get(f.provider_id)?.online === 1, completed: contact.get(f.provider_id)?.completed ?? 0,
      listings: listings.filter((l) => l.provider_id === f.provider_id),
    })),
  };
}
