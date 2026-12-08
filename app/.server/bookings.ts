// Service bookings: one workflow covering manual selection, automatic matching, ASAP/urgent,
// scheduled and quote-based work. Fulfilment status and payment status are tracked separately.
// Every transition is a guarded UPDATE so concurrent requests cannot double-book or double-assign.
import { hourlyLabour, serviceSplit } from "~/shared/pricing";
import { londonToMs, parseMinutes } from "~/shared/format";
import { AppError, alertStaff, audit, all, auditStmt, bad, can, conflict, eventStmt, like, newId, newRef, notFound, notifyStmt, one, page, rateLimit, run, stmt, unavailable, type Ctx, requireCap } from "./core";
import { createCheckout, netSplit, refundEntity, settleBooking } from "./payments";
import { ACTIVE_BOOKING_STATUSES, MAX_AHEAD_MS, MIN_LEAD_MS, findCandidates, type Candidate, type MatchRequest } from "./providers";
import { getSettings, servicesReadiness } from "./settings";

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
const matchRequest = (b: BookingRow): MatchRequest => ({ outward: b.addr_outward, lat: b.addr_lat, lng: b.addr_lng, startAt: b.start_at, timing: b.timing, urgent: b.urgent === 1, hoursX2: b.hours_x2 });

// Creation -------------------------------------------------------------------
export interface CreateBookingInput {
  mode: "manual" | "auto"; listing_id: string | null; category_id: string | null; basis: "fixed" | "hourly" | "quote" | null; max_price_pence: number | null;
  timing: "asap" | "scheduled"; urgent: boolean; date: string | null; time: string | null; hours_x2: number | null;
  address_id: string; description: string; photo_keys: string[]; consent: boolean;
}

/** Resolve the requested start, the request shape and the eligible providers without writing anything. */
async function resolveRequest(ctx: Ctx, input: CreateBookingInput) {
  const user = ctx.user!;
  const address = await one<{ line1: string; line2: string | null; city: string; postcode: string; outward: string; lat: number | null; lng: number | null; notes: string | null }>(
    ctx.db, "SELECT line1, line2, city, postcode, outward, lat, lng, notes FROM addresses WHERE id = ? AND user_id = ? AND deleted_at IS NULL", input.address_id, user.id);
  if (!address) throw bad("Choose an address for the job.", { address_id: "Choose an address." });
  const timing = input.urgent ? "asap" : input.timing;
  let startAt = ctx.now;
  if (timing === "scheduled") {
    const minutes = input.time ? parseMinutes(input.time) : null;
    const ms = input.date && minutes != null ? londonToMs(input.date, minutes) : null;
    if (ms == null) throw bad("Choose a date and time.", { date: "Choose a date and time." });
    if (ms < ctx.now + MIN_LEAD_MS) throw bad("Scheduled bookings must start at least 30 minutes from now. Choose ASAP for sooner.", { time: "Too soon." });
    if (ms > ctx.now + MAX_AHEAD_MS) throw bad("Bookings can be scheduled up to 120 days ahead.", { date: "Too far ahead." });
    startAt = ms;
  }
  const hoursX2 = input.hours_x2 && input.hours_x2 >= 1 && input.hours_x2 <= 48 ? input.hours_x2 : null;
  const req: MatchRequest = { outward: address.outward, lat: address.lat, lng: address.lng, startAt, timing, urgent: input.urgent, hoursX2 };
  let candidates: Candidate[];
  let categoryId: string;
  let basis: "fixed" | "hourly" | "quote";
  if (input.mode === "manual") {
    const listing = await one<{ category_id: string; pricing_type: "fixed" | "hourly" | "quote" }>(ctx.db, "SELECT category_id, pricing_type FROM listings WHERE id = ?", input.listing_id);
    if (!listing) throw notFound("That listing is no longer available.");
    categoryId = listing.category_id;
    basis = listing.pricing_type;
    if (basis === "hourly" && !hoursX2) throw bad("Choose how many hours you need.", { hours_x2: "Choose a duration." });
    candidates = await findCandidates(ctx, req, { listingId: input.listing_id!, mode: "manual" });
  } else {
    if (!input.category_id || !input.basis) throw bad("Choose a category and how you'd like to be charged.");
    const cat = await one<{ id: string }>(ctx.db, "SELECT id FROM categories WHERE id = ? AND kind = 'service' AND active = 1", input.category_id);
    if (!cat) throw notFound("That category isn't available.");
    categoryId = cat.id;
    basis = input.basis;
    if (basis === "hourly" && !hoursX2) throw bad("Choose how many hours you need.", { hours_x2: "Choose a duration." });
    // Consent: automatic matching never assigns a provider above the price ceiling the customer agreed.
    if (basis !== "quote" && !input.max_price_pence) throw bad("Enter the highest price you agree to pay.", { max_price_gbp: "Required for automatic matching." });
    candidates = await findCandidates(ctx, req, { categoryId, basis, maxPricePence: basis === "quote" ? null : input.max_price_pence, mode: "auto" });
  }
  return { address, timing, startAt, hoursX2, req, candidates, categoryId, basis } as const;
}

/** Live preview used by the booking form: how many real providers are eligible and at what prices. */
export async function previewMatch(ctx: Ctx, input: CreateBookingInput) {
  const r = await resolveRequest(ctx, { ...input, max_price_pence: input.max_price_pence ?? Number.MAX_SAFE_INTEGER });
  const prices = r.candidates.map((c) => c.unit_price_pence).filter((p): p is number => p != null);
  return { eligible: r.candidates.length, minPricePence: prices.length ? Math.min(...prices) : null, maxPricePence: prices.length ? Math.max(...prices) : null };
}

export async function createBooking(ctx: Ctx, input: CreateBookingInput) {
  const user = ctx.user!;
  const settings = await getSettings(ctx.db);
  if (!servicesReadiness(ctx.env, settings).ok) throw unavailable("Service bookings aren't open yet.");
  if (!input.consent) throw bad("Please confirm you agree to the price and booking terms shown.", { consent: "Required." });
  await rateLimit(ctx, `booking:${user.id}`, 20, 3600);
  const r = await resolveRequest(ctx, input);
  if (r.candidates.length === 0) {
    throw conflict(input.mode === "manual"
      ? "This provider isn't available for that time and address. Try another time, or use automatic matching."
      : "No eligible provider is available for this request right now. Try a different time or a higher price limit, or send us a custom request.");
  }
  const id = newId("bkg");
  const ref = newRef("SB");
  const first = r.candidates[0];
  const stmts = [
    stmt(ctx.db,
      `INSERT INTO bookings (id, ref, customer_id, category_id, listing_id, mode, timing, urgent, start_at, end_at, hours_x2, max_price_pence,
        addr_line1, addr_line2, addr_city, addr_postcode, addr_outward, addr_lat, addr_lng, addr_notes, description, pricing_type, status, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'matching',?)`,
      id, ref, user.id, r.categoryId, input.mode === "manual" ? input.listing_id : null, input.mode, r.timing, input.urgent ? 1 : 0, r.startAt, first.end_at, r.hoursX2,
      input.mode === "auto" && r.basis !== "quote" ? input.max_price_pence : null,
      r.address.line1, r.address.line2, r.address.city, r.address.postcode, r.address.outward, r.address.lat, r.address.lng, r.address.notes, input.description, r.basis, ctx.now),
    ...r.candidates.slice(0, 10).map((c, i) =>
      stmt(ctx.db, "INSERT INTO booking_offers (id, booking_id, provider_id, listing_id, rank, unit_price_pence, status) VALUES (?,?,?,?,?,?,'queued')", newId("off"), id, c.provider_id, c.listing_id, i, c.unit_price_pence)),
    ...input.photo_keys.slice(0, 6).map((key) =>
      stmt(ctx.db, "UPDATE uploads SET entity_type = 'booking', entity_id = ? WHERE key = ? AND user_id = ? AND purpose = 'booking_photo' AND entity_id IS NULL", id, key, user.id)),
    eventStmt(ctx, "booking", id, "requested", input.mode === "manual" ? "Customer chose a provider" : "Automatic matching requested"),
  ];
  await ctx.db.batch(stmts);
  await advanceOffers(ctx, id);
  return { id };
}

// Offers -----------------------------------------------------------------------
/** Activate queued offers until the booking has enough live offers, or mark it unassigned when none remain. */
export async function advanceOffers(ctx: Ctx, bookingId: string): Promise<void> {
  const settings = await getSettings(ctx.db);
  for (let guard = 0; guard < 12; guard++) {
    const b = await getRow(ctx, bookingId);
    if (!b || b.status !== "matching") return;
    const live = await one<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM booking_offers WHERE booking_id = ? AND status = 'pending' AND expires_at > ?", bookingId, ctx.now);
    const target = b.mode === "auto" && b.timing === "asap" ? 3 : 1; // ASAP work is offered to up to three providers at once; first to accept wins
    if ((live?.n ?? 0) >= target) return;
    const next = await one<{ id: string; provider_id: string; listing_id: string }>(ctx.db, "SELECT id, provider_id, listing_id FROM booking_offers WHERE booking_id = ? AND status = 'queued' ORDER BY rank LIMIT 1", bookingId);
    if (!next) {
      if ((live?.n ?? 0) > 0) return;
      const changed = await run(ctx.db, "UPDATE bookings SET status = 'unassigned' WHERE id = ? AND status = 'matching'", bookingId);
      if (changed) {
        await ctx.db.batch([
          eventStmt(ctx, "booking", bookingId, "unassigned", "No provider accepted the request", null),
          notifyStmt(ctx, b.customer_id, "No provider available yet", `We couldn't find a provider for booking ${b.ref}. You can try again, change the request or cancel.`, `/account/bookings/${bookingId}`, "booking.declined"),
        ]);
      }
      return;
    }
    // Re-check eligibility at the moment of offering: approvals, availability and calendars may have changed.
    const [cand] = await findCandidates(ctx, matchRequest(b), { listingId: next.listing_id, mode: b.mode, maxPricePence: b.max_price_pence });
    if (!cand) {
      await run(ctx.db, "UPDATE booking_offers SET status = 'withdrawn', responded_at = ? WHERE id = ? AND status = 'queued'", ctx.now, next.id);
      continue;
    }
    const ttl = (b.timing === "asap" ? settings.urgent_offer_ttl_minutes : settings.offer_ttl_minutes) ?? 15;
    const activated = await run(ctx.db, "UPDATE booking_offers SET status = 'pending', offered_at = ?, expires_at = ?, unit_price_pence = ? WHERE id = ? AND status = 'queued'", ctx.now, ctx.now + ttl * 60_000, cand.unit_price_pence, next.id);
    if (!activated) continue;
    if (cand.auto_accept === 1) {
      try {
        await acceptOffer(ctx, next.id, next.provider_id, "auto");
        return;
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        continue; // clash or no longer eligible: move on to the next provider
      }
    }
    await notifyStmt(ctx, next.provider_id, b.urgent ? "Urgent job offer" : "New job offer", `A customer in ${b.addr_outward} needs ${cand.title}. Respond before the offer expires.`, "/provider/jobs").run();
  }
}

/** Assign the booking to the provider behind this offer. Exactly one concurrent caller can succeed. */
async function acceptOffer(ctx: Ctx, offerId: string, providerId: string, via: "provider" | "auto"): Promise<void> {
  const offer = await one<{ id: string; booking_id: string; listing_id: string; provider_id: string }>(
    ctx.db, "SELECT id, booking_id, listing_id, provider_id FROM booking_offers WHERE id = ? AND provider_id = ? AND status = 'pending' AND expires_at > ?", offerId, providerId, ctx.now);
  if (!offer) throw conflict("This offer has expired or is no longer available.");
  const b = await getRow(ctx, offer.booking_id);
  if (!b || b.status !== "matching") throw conflict("This job has already been taken.");
  const [cand] = await findCandidates(ctx, matchRequest(b), { listingId: offer.listing_id, mode: b.mode, maxPricePence: b.max_price_pence });
  if (!cand) {
    await run(ctx.db, "UPDATE booking_offers SET status = 'withdrawn', responded_at = ? WHERE id = ?", ctx.now, offer.id);
    await advanceOffers(ctx, b.id);
    throw conflict("You're no longer eligible for this job — check your availability, calendar and approvals.");
  }
  const settings = await getSettings(ctx.db);
  let labour: number | null = null;
  if (cand.pricing_type === "fixed") labour = cand.unit_price_pence!;
  else if (cand.pricing_type === "hourly") labour = hourlyLabour(cand.unit_price_pence!, b.hours_x2!);
  const split = labour == null ? null : serviceSplit(labour, 0, settings.commission_on_materials === "yes");
  const nextStatus = cand.pricing_type === "quote" ? "quote_requested" : "accepted";
  const assigned = await run(
    ctx.db,
    `UPDATE bookings SET provider_id = ?, listing_id = ?, status = ?, pricing_type = ?, unit_price_pence = ?, labour_pence = ?, total_pence = ?, commission_pence = ?, entitlement_pence = ?, end_at = ?, accepted_at = ?
     WHERE id = ? AND status = 'matching' AND provider_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM bookings k WHERE k.provider_id = ? AND k.id != ? AND k.status IN ${ACTIVE_BOOKING_STATUSES} AND k.start_at < ? AND k.end_at > ?)`,
    providerId, offer.listing_id, nextStatus, cand.pricing_type, cand.unit_price_pence, labour, split?.totalPence ?? null, split?.commissionPence ?? null, split?.entitlementPence ?? null, cand.end_at, ctx.now,
    b.id, providerId, b.id, cand.end_at, b.start_at,
  );
  if (!assigned) throw conflict("This job has already been taken or clashes with your calendar.");
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE booking_offers SET status = 'accepted', responded_at = ? WHERE id = ?", ctx.now, offer.id),
    stmt(ctx.db, "UPDATE booking_offers SET status = 'withdrawn', responded_at = ? WHERE booking_id = ? AND id != ? AND status IN ('pending','queued')", ctx.now, b.id, offer.id),
    eventStmt(ctx, "booking", b.id, "provider_assigned", via === "auto" ? `${cand.display_name} accepted automatically` : `${cand.display_name} accepted`, via === "auto" ? null : providerId),
    notifyStmt(ctx, b.customer_id, cand.pricing_type === "quote" ? "Provider found — quote on its way" : "Provider accepted your booking",
      cand.pricing_type === "quote" ? `${cand.display_name} will send a quote for booking ${b.ref}.` : `${cand.display_name} accepted booking ${b.ref}. Pay to confirm it.`, `/account/bookings/${b.id}`, "booking.accepted"),
    ...(via === "auto" ? [notifyStmt(ctx, providerId, "Job auto-accepted", `Booking ${b.ref} was accepted automatically.`, `/provider/jobs/${b.id}`, "booking.accepted")] : []),
  ]);
}

export async function respondOffer(ctx: Ctx, input: { offer_id: string; accept: boolean }) {
  const user = ctx.user!;
  if (input.accept) {
    const offer = await one<{ booking_id: string }>(ctx.db, "SELECT booking_id FROM booking_offers WHERE id = ? AND provider_id = ?", input.offer_id, user.id);
    if (!offer) throw notFound();
    await acceptOffer(ctx, input.offer_id, user.id, "provider");
    return { booking_id: offer.booking_id };
  }
  const declined = await one<{ booking_id: string }>(ctx.db, "UPDATE booking_offers SET status = 'declined', responded_at = ? WHERE id = ? AND provider_id = ? AND status = 'pending' RETURNING booking_id", ctx.now, input.offer_id, user.id);
  if (!declined) throw conflict("This offer is no longer open.");
  await eventStmt(ctx, "booking", declined.booking_id, "offer_declined", null).run();
  await advanceOffers(ctx, declined.booking_id);
  return {};
}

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
  if (bookingId) return;
  // A request left with nobody to answer it (e.g. an interrupted request) moves on to the next provider, or is reported as unassigned.
  const stalled = await all<{ id: string }>(ctx.db, "SELECT b.id FROM bookings b WHERE b.status = 'matching' AND NOT EXISTS (SELECT 1 FROM booking_offers o WHERE o.booking_id = b.id AND o.status = 'pending' AND o.expires_at > ?) LIMIT 25", ctx.now);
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
export async function proposeRevision(ctx: Ctx, input: { booking_id: string; labour_pence: number; materials_pence: number; note: string | null }) {
  const user = ctx.user!;
  const b = await getRow(ctx, input.booking_id);
  if (!b || b.provider_id !== user.id) throw notFound();
  const kind = ["quote_requested", "quoted"].includes(b.status) ? "quote" : ["accepted", "confirmed", "en_route", "in_progress"].includes(b.status) ? "change" : null;
  if (!kind) throw conflict("The price can't be changed at this stage.");
  const settings = await getSettings(ctx.db);
  if (input.materials_pence > 0 && settings.commission_on_materials == null) throw bad("Materials can't be itemised separately yet. Include everything in a single price or contact support.", { materials_gbp: "Not available yet." });
  const total = input.labour_pence + input.materials_pence;
  if (total < 100 || total > 5_000_000) throw bad("Enter a total between £1 and £50,000.", { labour_gbp: "Check the amount." });
  if (kind === "change" && total === b.total_pence && input.materials_pence === b.materials_pence) throw bad("That's the same as the current price.");
  const id = newId("rev");
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE booking_revisions SET status = 'superseded', responded_at = ? WHERE booking_id = ? AND status = 'proposed'", ctx.now, b.id),
    stmt(ctx.db, "INSERT INTO booking_revisions (id, booking_id, provider_id, kind, labour_pence, materials_pence, note, created_at) VALUES (?,?,?,?,?,?,?,?)", id, b.id, user.id, kind, input.labour_pence, input.materials_pence, input.note, ctx.now),
    ...(kind === "quote" ? [stmt(ctx.db, "UPDATE bookings SET status = 'quoted' WHERE id = ? AND status IN ('quote_requested','quoted')", b.id)] : []),
    eventStmt(ctx, "booking", b.id, kind === "quote" ? "quote_sent" : "change_requested", input.note),
    notifyStmt(ctx, b.customer_id, kind === "quote" ? "You have a quote" : "Price change needs your approval", `Review and respond for booking ${b.ref}.`, `/account/bookings/${b.id}`, kind === "quote" ? "booking.quote" : "booking.price_change"),
  ]);
  return { id };
}

export async function respondRevision(ctx: Ctx, input: { revision_id: string; accept: boolean }) {
  const user = ctx.user!;
  const rev = await one<{ id: string; booking_id: string; kind: "quote" | "change"; labour_pence: number; materials_pence: number }>(ctx.db, "SELECT * FROM booking_revisions WHERE id = ? AND status = 'proposed'", input.revision_id);
  const b = rev ? await getRow(ctx, rev.booking_id) : null;
  if (!rev || !b || b.customer_id !== user.id) throw notFound();
  if (["cancelled", "completed", "disputed"].includes(b.status)) throw conflict("This booking can no longer be changed.");
  const claimed = await run(ctx.db, "UPDATE booking_revisions SET status = ?, responded_at = ? WHERE id = ? AND status = 'proposed'", input.accept ? "accepted" : "rejected", ctx.now, rev.id);
  if (!claimed) throw conflict("This has already been answered.");
  if (!input.accept) {
    await ctx.db.batch([
      ...(rev.kind === "quote" ? [stmt(ctx.db, "UPDATE bookings SET status = 'quote_requested' WHERE id = ? AND status = 'quoted'", b.id)] : []),
      eventStmt(ctx, "booking", b.id, rev.kind === "quote" ? "quote_declined" : "change_declined"),
      notifyStmt(ctx, b.provider_id!, rev.kind === "quote" ? "Quote declined" : "Price change declined", `The customer declined for booking ${b.ref}.`, `/provider/jobs/${b.id}`, "booking.declined"),
    ]);
    return {};
  }
  const settings = await getSettings(ctx.db);
  const split = serviceSplit(rev.labour_pence, rev.materials_pence, settings.commission_on_materials === "yes");
  await ctx.db.batch([
    stmt(ctx.db, `UPDATE bookings SET labour_pence = ?, materials_pence = ?, total_pence = ?, commission_pence = ?, entitlement_pence = ?${rev.kind === "quote" ? ", status = 'accepted', accepted_at = ?" : ""} WHERE id = ?`,
      ...(rev.kind === "quote" ? [rev.labour_pence, rev.materials_pence, split.totalPence, split.commissionPence, split.entitlementPence, ctx.now, b.id] : [rev.labour_pence, rev.materials_pence, split.totalPence, split.commissionPence, split.entitlementPence, b.id])),
    eventStmt(ctx, "booking", b.id, rev.kind === "quote" ? "quote_accepted" : "change_approved"),
    notifyStmt(ctx, b.provider_id!, rev.kind === "quote" ? "Quote accepted" : "Price change approved", `The customer approved for booking ${b.ref}.`, `/provider/jobs/${b.id}`, "booking.accepted"),
  ]);
  // A lower agreed total after payment is returned straight away; a higher one becomes an amount due.
  const netPaid = b.paid_pence - Math.min(b.refunded_pence, b.paid_pence);
  if (netPaid > split.totalPence) await refundEntity(ctx, "booking", b.id, netPaid - split.totalPence, "Agreed price reduced", `change:${rev.id}`, null);
  return {};
}

// Payment ------------------------------------------------------------------------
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
  const listing = b.listing_id ? await one<{ title: string }>(ctx.db, "SELECT title FROM listings WHERE id = ?", b.listing_id) : null;
  return createCheckout(ctx, {
    kind: first ? "booking" : "booking_adjustment", entityType: "booking", entityId: b.id, ref: b.ref,
    lines: [{ name: `${first ? "" : "Additional payment — "}${listing?.title ?? "Service booking"} (${b.ref})`, amountPence: due }],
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
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE booking_offers SET status = 'withdrawn', responded_at = ? WHERE booking_id = ? AND status IN ('pending','queued')", ctx.now, b.id),
    stmt(ctx.db, "UPDATE booking_revisions SET status = 'superseded', responded_at = ? WHERE booking_id = ? AND status = 'proposed'", ctx.now, b.id),
    stmt(ctx.db, "DELETE FROM locations WHERE entity_type = 'booking' AND entity_id = ?", b.id),
    eventStmt(ctx, "booking", b.id, "cancelled", reason),
    ...others.map((id) => notifyStmt(ctx, id, "Booking cancelled", `Booking ${b.ref} was cancelled: ${reason}`, id === b.customer_id ? `/account/bookings/${b.id}` : `/provider/jobs/${b.id}`, "booking.cancelled")),
  ]);
  const refundable = b.paid_pence + b.tip_pence - b.refunded_pence;
  if (refundable > 0) await refundEntity(ctx, "booking", b.id, refundable, `Booking cancelled: ${reason}`, `cancel:${b.id}`, ctx.user?.id ?? null);
}

export async function cancelBooking(ctx: Ctx, input: { booking_id: string; reason: string }) {
  const user = ctx.user!;
  const b = await getRow(ctx, input.booking_id);
  if (!b) throw notFound();
  if (b.customer_id === user.id) await doCancel(ctx, b, input.reason, ["matching", "unassigned", "quote_requested", "quoted", "accepted", "confirmed"]);
  else if (b.provider_id === user.id) await doCancel(ctx, b, input.reason, ["quote_requested", "quoted", "accepted", "confirmed"]);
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

/** Customer asks us to look for another provider after nobody accepted. Price consent is given afresh. */
export async function rematchBooking(ctx: Ctx, input: { booking_id: string; max_price_pence: number | null }) {
  const b = await getRow(ctx, input.booking_id);
  if (!b || b.customer_id !== ctx.user!.id) throw notFound();
  if (b.status !== "unassigned") throw conflict("This booking isn't waiting for a provider.");
  if (!servicesReadiness(ctx.env, await getSettings(ctx.db)).ok) throw unavailable("Service bookings aren't open at the moment.");
  const basis = b.pricing_type ?? "quote";
  if (basis !== "quote" && !input.max_price_pence) throw bad("Enter the highest price you agree to pay.", { max_price_gbp: "Required." });
  const startAt = b.timing === "asap" ? ctx.now : b.start_at;
  if (startAt < ctx.now) throw conflict("The requested time has passed. Please make a new booking.");
  const tried = await all<{ provider_id: string }>(ctx.db, "SELECT provider_id FROM booking_offers WHERE booking_id = ?", b.id);
  const cap = basis === "quote" ? null : input.max_price_pence;
  const candidates = await findCandidates(ctx, { ...matchRequest(b), startAt }, { categoryId: b.category_id, basis, maxPricePence: cap, mode: "auto", excludeProviders: tried.map((t) => t.provider_id) });
  if (!candidates.length) throw conflict("No other eligible provider is available right now.");
  const last = await one<{ r: number | null }>(ctx.db, "SELECT MAX(rank) AS r FROM booking_offers WHERE booking_id = ?", b.id);
  const changed = await run(ctx.db, "UPDATE bookings SET status = 'matching', mode = 'auto', listing_id = NULL, max_price_pence = ?, start_at = ?, end_at = ? WHERE id = ? AND status = 'unassigned'", cap, startAt, startAt + (b.end_at - b.start_at), b.id);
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
/** Offer the job to a specific provider. Eligibility and the customer's price consent still apply. */
export async function staffAssign(ctx: Ctx, input: { booking_id: string; listing_id: string; reason: string }) {
  const b = await getRow(ctx, input.booking_id);
  if (!b) throw notFound();
  if (!["matching", "unassigned"].includes(b.status)) throw conflict("Only unassigned bookings can be offered to a provider.");
  const req = { ...matchRequest(b), startAt: b.timing === "asap" ? ctx.now : b.start_at };
  const [cand] = await findCandidates(ctx, req, { listingId: input.listing_id, mode: "auto", basis: b.pricing_type, maxPricePence: b.max_price_pence });
  if (!cand) throw bad("That provider isn't eligible for this booking (approval, area, availability, calendar, pricing basis or the customer's price limit).");
  const last = await one<{ r: number | null }>(ctx.db, "SELECT MAX(rank) AS r FROM booking_offers WHERE booking_id = ?", b.id);
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE bookings SET status = 'matching', mode = 'auto', start_at = ?, end_at = ? WHERE id = ? AND status IN ('matching','unassigned')", req.startAt, req.startAt + (b.end_at - b.start_at), b.id),
    stmt(ctx.db, "INSERT INTO booking_offers (id, booking_id, provider_id, listing_id, rank, unit_price_pence, status) VALUES (?,?,?,?,?,?,'queued') ON CONFLICT(booking_id, provider_id) DO UPDATE SET status = 'queued', listing_id = excluded.listing_id, rank = excluded.rank",
      newId("off"), b.id, cand.provider_id, cand.listing_id, (last?.r ?? 0) + 1, cand.unit_price_pence),
    eventStmt(ctx, "booking", b.id, "staff_offered", `Offered to ${cand.display_name}: ${input.reason}`),
    auditStmt(ctx, "booking.assign", "booking", b.id, input.reason, { provider: cand.provider_id }),
  ]);
  await advanceOffers(ctx, b.id);
  return {};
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

export async function getBooking(ctx: Ctx, id: string) {
  const user = ctx.user!;
  await expireStaleBookings(ctx, id);
  const b = await getRow(ctx, id);
  if (!b) throw notFound();
  const offer = await one<{ id: string; status: string; expires_at: number | null; unit_price_pence: number | null; listing_id: string }>(
    ctx.db, "SELECT id, status, expires_at, unit_price_pence, listing_id FROM booking_offers WHERE booking_id = ? AND provider_id = ? ORDER BY rank DESC LIMIT 1", id, user.id);
  let viewer: BookingViewer;
  if (b.customer_id === user.id) viewer = "customer";
  else if (b.provider_id === user.id) viewer = "provider";
  else if (can(user, "bookings.view")) viewer = "staff";
  else if (offer && offer.status === "pending" && (offer.expires_at ?? 0) > ctx.now) viewer = "offered";
  else throw notFound(); // never reveal that a booking exists to unrelated users
  const full = viewer !== "offered";
  const settings = await getSettings(ctx.db);
  const [customer, provider, listing, category, revisions, events, review, photos, payments, offers, cases, location] = await Promise.all([
    one<{ name: string; phone: string | null; account_type: string; business_name: string | null }>(ctx.db, "SELECT name, phone, account_type, business_name FROM users WHERE id = ?", b.customer_id),
    b.provider_id ? one<{ user_id: string; display_name: string; phone: string; avatar_key: string | null }>(ctx.db, "SELECT user_id, display_name, phone, avatar_key FROM provider_profiles WHERE user_id = ?", b.provider_id) : null,
    one<{ id: string; title: string; duration_minutes: number }>(ctx.db, "SELECT id, title, duration_minutes FROM listings WHERE id = ?", b.listing_id ?? offer?.listing_id ?? ""),
    one<{ name: string }>(ctx.db, "SELECT name FROM categories WHERE id = ?", b.category_id),
    full ? all<{ id: string; kind: string; labour_pence: number; materials_pence: number; note: string | null; status: string; created_at: number }>(ctx.db, "SELECT id, kind, labour_pence, materials_pence, note, status, created_at FROM booking_revisions WHERE booking_id = ? ORDER BY created_at DESC", id) : [],
    full ? all<{ type: string; note: string | null; created_at: number; actor: string | null }>(ctx.db, "SELECT e.type, e.note, e.created_at, u.name AS actor FROM events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.entity_type = 'booking' AND e.entity_id = ? ORDER BY e.created_at, e.rowid", id) : [],
    one<{ id: string; rating: number; body: string | null; status: string; created_at: number; reported_at: number | null }>(ctx.db, "SELECT id, rating, body, status, created_at, reported_at FROM reviews WHERE booking_id = ?", id),
    all<{ key: string; purpose: string }>(ctx.db, "SELECT key, purpose FROM uploads WHERE entity_type = 'booking' AND entity_id = ? ORDER BY created_at", id),
    viewer === "customer" || viewer === "staff" ? all<{ id: string; kind: string; amount_pence: number; tip_pence: number; status: string; refunded_pence: number; created_at: number; paid_at: number | null }>(ctx.db, "SELECT id, kind, amount_pence, tip_pence, status, refunded_pence, created_at, paid_at FROM payments WHERE entity_type = 'booking' AND entity_id = ? AND status != 'expired' ORDER BY created_at", id) : [],
    viewer === "staff" ? all<{ id: string; status: string; rank: number; unit_price_pence: number | null; expires_at: number | null; display_name: string; listing_id: string }>(ctx.db, "SELECT o.id, o.status, o.rank, o.unit_price_pence, o.expires_at, p.display_name, o.listing_id FROM booking_offers o JOIN provider_profiles p ON p.user_id = o.provider_id WHERE o.booking_id = ? ORDER BY o.rank", id) : [],
    full ? all<{ id: string; ref: string; status: string; kind: string }>(ctx.db, `SELECT id, ref, status, kind FROM support_cases WHERE entity_type = 'booking' AND entity_id = ? ${viewer === "staff" ? "" : "AND user_id = ?"}`, ...(viewer === "staff" ? [id] : [id, user.id])) : [],
    full ? one<{ lat: number; lng: number; accuracy: number | null; recorded_at: number; sharing: number }>(ctx.db, "SELECT lat, lng, accuracy, recorded_at, sharing FROM locations WHERE entity_type = 'booking' AND entity_id = ?", id) : null,
  ]);
  const split = b.total_pence != null ? netSplit(b, settings.commission_on_materials === "yes") : null;
  // A customer who picked a provider themself agreed to that listing's price, so show it while they wait for an answer.
  const chosen = viewer === "customer" && b.mode === "manual" && b.unit_price_pence == null
    ? await one<{ unit_price_pence: number | null }>(ctx.db, "SELECT unit_price_pence FROM booking_offers WHERE booking_id = ? ORDER BY rank LIMIT 1", id) : null;
  return {
    viewer,
    booking: {
      id: b.id, ref: b.ref, status: b.status, payment_status: b.payment_status, transfer_status: viewer === "customer" ? null : b.transfer_status,
      transfer_hold_reason: (viewer === "provider" || viewer === "staff") && b.transfer_status === "blocked" ? b.transfer_hold_reason : null, mode: b.mode, timing: b.timing, urgent: b.urgent === 1,
      start_at: b.start_at, end_at: b.end_at, hours_x2: b.hours_x2, description: b.description, pricing_type: b.pricing_type,
      unit_price_pence: b.unit_price_pence ?? offer?.unit_price_pence ?? chosen?.unit_price_pence ?? null, labour_pence: b.labour_pence, materials_pence: b.materials_pence, total_pence: b.total_pence,
      commission_pence: viewer === "customer" ? null : b.commission_pence, entitlement_pence: viewer === "customer" ? null : b.entitlement_pence,
      tip_pence: b.tip_pence, paid_pence: b.paid_pence, refunded_pence: b.refunded_pence, due_pence: bookingDue(b), max_price_pence: viewer === "provider" || viewer === "offered" ? null : b.max_price_pence,
      cancel_reason: b.cancel_reason, created_at: b.created_at, completed_at: b.completed_at, customer_confirmed_at: b.customer_confirmed_at, category_id: b.category_id,
      // The street address is shared with the provider only once they are assigned.
      address: full ? { line1: b.addr_line1, line2: b.addr_line2, city: b.addr_city, postcode: b.addr_postcode, notes: b.addr_notes, lat: b.addr_lat, lng: b.addr_lng } : null,
      area: `${b.addr_city}, ${b.addr_outward}`,
    },
    customer: viewer === "customer" ? null : { name: full ? customer!.name : customer!.name.split(" ")[0], phone: viewer === "provider" && ["cancelled", "matching", "unassigned"].includes(b.status) ? null : full ? customer!.phone : null, business_name: full ? customer!.business_name : null },
    provider: provider ? { id: provider.user_id, display_name: provider.display_name, avatar_key: provider.avatar_key, phone: ["accepted", "confirmed", "en_route", "in_progress", "quote_requested", "quoted"].includes(b.status) || viewer === "staff" ? provider.phone : null } : null,
    listing, category: category?.name ?? "", revisions, events, review, photos: full ? photos : [], payments, offers,
    myOffer: viewer === "offered" || viewer === "provider" ? offer : null,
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
  const items = await all<{ id: string; ref: string; status: string; payment_status: string; start_at: number; timing: string; total_pence: number | null; category: string; title: string | null; provider: string | null }>(
    ctx.db,
    `SELECT b.id, b.ref, b.status, b.payment_status, b.start_at, b.timing, b.total_pence, c.name AS category, l.title, p.display_name AS provider
     FROM bookings b JOIN categories c ON c.id = b.category_id LEFT JOIN listings l ON l.id = b.listing_id LEFT JOIN provider_profiles p ON p.user_id = b.provider_id
     WHERE b.customer_id = ? ORDER BY b.created_at DESC LIMIT ? OFFSET ?`,
    ctx.user!.id, pg.limit + 1, pg.offset,
  );
  return { items: items.slice(0, pg.limit), page: pg.page, hasMore: items.length > pg.limit };
}

export async function listProviderJobs(ctx: Ctx) {
  const user = ctx.user!;
  await expireStaleBookings(ctx);
  const [offers, active, past] = await Promise.all([
    all<{ offer_id: string; booking_id: string; expires_at: number; unit_price_pence: number | null; title: string; pricing_type: string; start_at: number; timing: string; urgent: number; hours_x2: number | null; area: string; description: string }>(
      ctx.db,
      `SELECT o.id AS offer_id, b.id AS booking_id, o.expires_at, o.unit_price_pence, l.title, l.pricing_type, b.start_at, b.timing, b.urgent, b.hours_x2, b.addr_city || ', ' || b.addr_outward AS area, substr(b.description, 1, 240) AS description
       FROM booking_offers o JOIN bookings b ON b.id = o.booking_id JOIN listings l ON l.id = o.listing_id
       WHERE o.provider_id = ? AND o.status = 'pending' AND o.expires_at > ? AND b.status = 'matching' ORDER BY o.expires_at`,
      user.id, ctx.now),
    all<{ id: string; ref: string; status: string; payment_status: string; start_at: number; end_at: number; timing: string; urgent: number; total_pence: number | null; title: string | null; customer: string; area: string }>(
      ctx.db,
      `SELECT b.id, b.ref, b.status, b.payment_status, b.start_at, b.end_at, b.timing, b.urgent, b.total_pence, l.title, u.name AS customer, b.addr_city || ', ' || b.addr_postcode AS area
       FROM bookings b JOIN users u ON u.id = b.customer_id LEFT JOIN listings l ON l.id = b.listing_id
       WHERE b.provider_id = ? AND b.status IN ('quote_requested','quoted','accepted','confirmed','en_route','in_progress','disputed') ORDER BY b.start_at LIMIT 200`,
      user.id),
    all<{ id: string; ref: string; status: string; start_at: number; total_pence: number | null; title: string | null; customer: string; transfer_status: string }>(
      ctx.db,
      `SELECT b.id, b.ref, b.status, b.start_at, b.total_pence, l.title, u.name AS customer, b.transfer_status
       FROM bookings b JOIN users u ON u.id = b.customer_id LEFT JOIN listings l ON l.id = b.listing_id
       WHERE b.provider_id = ? AND b.status IN ('completed','cancelled') ORDER BY b.start_at DESC LIMIT 100`,
      user.id),
  ]);
  return { offers, active, past, now: ctx.now };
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
  else if (input.status) {
    where.push("b.status = ?");
    args.push(input.status);
  }
  if (input.q) {
    where.push("(b.ref LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR p.display_name LIKE ? ESCAPE '\\')");
    const t = like(input.q.slice(0, 80));
    args.push(t, t, t, t);
  }
  const items = await all<{ id: string; ref: string; status: string; payment_status: string; transfer_status: string; transfer_hold_reason: string | null; start_at: number; total_pence: number | null; customer: string; provider: string | null; category: string; created_at: number }>(
    ctx.db,
    `SELECT b.id, b.ref, b.status, b.payment_status, b.transfer_status, b.transfer_hold_reason, b.start_at, b.total_pence, u.name AS customer, p.display_name AS provider, c.name AS category, b.created_at
     FROM bookings b JOIN users u ON u.id = b.customer_id JOIN categories c ON c.id = b.category_id LEFT JOIN provider_profiles p ON p.user_id = b.provider_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY b.created_at DESC LIMIT ? OFFSET ?`,
    ...args, pg.limit + 1, pg.offset,
  );
  return { items: items.slice(0, pg.limit), page: pg.page, hasMore: items.length > pg.limit };
}

/** Providers staff could offer this booking to right now (already filtered by real eligibility). */
export async function staffCandidates(ctx: Ctx, bookingId: string) {
  requireCap(ctx, "bookings.view");
  const b = await getRow(ctx, bookingId);
  if (!b || !["matching", "unassigned"].includes(b.status)) return [];
  const req = { ...matchRequest(b), startAt: b.timing === "asap" ? ctx.now : b.start_at };
  if (req.startAt < ctx.now) return [];
  return findCandidates(ctx, req, { categoryId: b.category_id, mode: "auto", basis: b.pricing_type, maxPricePence: b.max_price_pence });
}

