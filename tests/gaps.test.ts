import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { financeExceptions, getApplication, overview } from "../app/.server/admin";
import { handleApi, runScheduled } from "../app/.server/api";
import { getBooking, providerEarnings, staffListBookings } from "../app/.server/bookings";
import { getThread } from "../app/.server/comms";
import { driverWorkspace } from "../app/.server/orders";
import { getProviderWorkspace } from "../app/.server/providers";
import { stripeDouble } from "./stripe-double";
import { type Client, ORIGIN, addAddress, anon, completeCheckout, openServices, provider, row, rows, signUp, staff, tomorrow, uniq, webhook, zone } from "./helpers";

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
const audited = (action: string, entityId: string) => rows<{ reason: string | null; meta: string | null; actor_id: string | null }>("SELECT reason, meta, actor_id FROM audit_log WHERE action = ? AND entity_id = ? ORDER BY created_at", action, entityId);

let admin: Client;
beforeAll(async () => {
  admin = await staff("admin");
  await openServices(admin);
});

const apply = (c: Client) => c.must("provider.apply", { type: "individual", display_name: `Applicant ${uniq()}`, legal_name: "Alex Applicant", phone: "07700 900222", base_postcode: "RM9 5XX", uk_wide: true, category_ids: ["cleaning"] });
async function document(c: Client, context: "provider" | "driver" = "provider", kind = context === "provider" ? "insurance" : "driving_licence") {
  const key = await upload(c, "document", PDF, "evidence.pdf", "application/pdf");
  const { id } = await c.must<{ id: string }>("document.add", { context, kind, upload_key: key });
  return { id, key };
}

/** A completed £50 booking, paid in full, that the customer has not yet confirmed. */
async function finished(price = "50") {
  const z = zone();
  const p = await provider(admin, { areas: z.outward, price });
  const customer = await signUp();
  const addressId = await addAddress(customer, z.postcode);
  const { id } = await customer.must("booking.create", { mode: "manual", listing_id: p.listingId, address_id: addressId, timing: "scheduled", urgent: false, date: tomorrow(), time: "10:00", description: "Test job", consent: true });
  const offer = (await row("SELECT id FROM booking_offers WHERE booking_id = ? AND status = 'pending'", id))!.id;
  await p.client.must("booking.offer", { offer_id: offer, accept: true });
  const { url, paymentId } = await customer.must("booking.pay", { booking_id: id });
  const session = await completeCheckout(url);
  for (const to of ["en_route", "in_progress", "completed"]) await p.client.must("booking.progress", { booking_id: id, to });
  const acct = (await row("SELECT stripe_account_id AS a FROM provider_profiles WHERE user_id = ?", p.client.userId))!.a as string;
  return { z, p, customer, id, paymentId: paymentId as string, session, acct };
}
const transfersTo = (acct: string) => [...stripeDouble.transfers.values()].filter((t) => t.destination === acct);
const transferState = async (id: string) => (await row<{ transfer_status: string; transfer_hold_reason: string | null }>("SELECT transfer_status, transfer_hold_reason FROM bookings WHERE id = ?", id))!;

describe("listing photos", () => {
  it("a provider can remove the photo from their own listing, and the file goes with it", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, stripe: false });
    const other = await provider(admin, { areas: z.outward, stripe: false });
    const base = { id: p.listingId, category_id: "cleaning", title: "Home clean", description: "A thorough clean of the whole home.", pricing_type: "fixed", price_gbp: "50", allow_manual: true, allow_auto: true };
    const first = await upload(p.client, "listing", PNG);
    await p.client.must("listing.save", { ...base, image_key: first });
    expect((await row("SELECT image_key FROM listings WHERE id = ?", p.listingId))!.image_key).toBe(first);

    // Replacing the photo releases the old file instead of leaving it behind.
    const second = await upload(p.client, "listing", PNG);
    await p.client.must("listing.save", { ...base, image_key: second });
    expect(await stored(first)).toEqual({ row: false, file: false });
    expect(await stored(second)).toEqual({ row: true, file: true });

    expect((await other.client.call("listing.photo.remove", { id: p.listingId })).status).toBe(404); // not their listing
    expect((await (await signUp()).call("listing.photo.remove", { id: p.listingId })).status).toBe(403); // not a provider at all
    expect((await anon().call("listing.photo.remove", { id: p.listingId })).status).toBe(401);
    expect((await row("SELECT image_key FROM listings WHERE id = ?", p.listingId))!.image_key).toBe(second);

    expect(await p.client.must("listing.photo.remove", { id: p.listingId })).toEqual({ removed: true });
    expect(await row("SELECT image_key, status FROM listings WHERE id = ?", p.listingId)).toEqual({ image_key: null, status: "published" }); // the listing itself is untouched
    expect(await stored(second)).toEqual({ row: false, file: false });
    expect((await anon().get(`/media/${second.slice(7)}`)).status).toBe(404);
    expect(await p.client.must("listing.photo.remove", { id: p.listingId })).toEqual({ removed: false }); // nothing left to remove
  });

  it("a suspended listing's photo can't be changed by the provider", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, stripe: false });
    const key = await upload(p.client, "listing", PNG);
    await p.client.must("listing.save", { id: p.listingId, category_id: "cleaning", title: "Home clean", description: "A thorough clean.", pricing_type: "fixed", price_gbp: "50", allow_manual: true, allow_auto: true, image_key: key });
    await admin.must("admin.listing.moderate", { id: p.listingId, action: "suspend", note: "Photo under review" });
    expect((await p.client.call("listing.photo.remove", { id: p.listingId })).status).toBe(403);
    expect(await stored(key)).toEqual({ row: true, file: true }); // the evidence staff are reviewing is kept
  });
});

describe("removing application documents", () => {
  it("an applicant can withdraw a document while the application is pending; the record stays for staff", async () => {
    const applicant = await signUp("Doc Remover");
    await apply(applicant);
    const kept = await document(applicant);
    const doc = await document(applicant);
    expect((await (await signUp()).call("document.remove", { id: doc.id })).status).toBe(404); // someone else's document
    expect((await anon().call("document.remove", { id: doc.id })).status).toBe(401);

    await applicant.must("document.remove", { id: doc.id });
    expect((await env.BUCKET!.head(doc.key))).toBeNull(); // the file itself is deleted
    expect((await applicant.get(`/files/${doc.key.slice(8)}`)).status).toBe(404);
    expect((await row("SELECT status, removed_at IS NOT NULL AS removed FROM documents WHERE id = ?", doc.id))).toEqual({ status: "submitted", removed: 1 });
    expect((await applicant.call("document.remove", { id: doc.id })).status).toBe(404); // already removed

    const workspace = await getProviderWorkspace(await applicant.ctx());
    expect(workspace!.documents.map((d: { id: string }) => d.id)).toEqual([kept.id]);
    const ops = await staff("operations");
    const application = await getApplication(await ops.ctx(), "provider", applicant.userId);
    expect(application.documents.map((d) => d.id)).toEqual([kept.id]);
    expect(application.removedDocuments.map((d) => d.id)).toEqual([doc.id]);
    expect((await ops.call("admin.document.review", { id: doc.id, status: "accepted", note: "" })).status).toBe(404); // a withdrawn document can't be accepted
    const [entry] = await audited("document.remove", applicant.userId);
    expect(entry.actor_id).toBe(applicant.userId);
    expect(JSON.parse(entry.meta!)).toMatchObject({ document: doc.id, kind: "insurance", status: "submitted" });
  });

  it("an accepted document can never be removed, and reviewed applications keep their evidence", async () => {
    const applicant = await signUp("Doc Keeper");
    await apply(applicant);
    const ops = await staff("operations");
    const accepted = await document(applicant);
    await ops.must("admin.document.review", { id: accepted.id, status: "accepted", note: "Checked against the insurer's schedule" });
    const refusal = await applicant.call("document.remove", { id: accepted.id });
    expect(refusal.status).toBe(409);
    expect(refusal.error?.message).toContain("accepted");
    expect(await env.BUCKET!.head(accepted.key)).not.toBeNull();

    // Once the application has been decided, only a document staff rejected can be withdrawn.
    const rejected = await document(applicant);
    const submitted = await document(applicant);
    await ops.must("admin.document.review", { id: rejected.id, status: "rejected", note: "Photo is unreadable" });
    await admin.must("admin.provider.review", { user_id: applicant.userId, action: "approve", reason: "Identity checked" });
    expect((await applicant.call("document.remove", { id: submitted.id })).status).toBe(409);
    await applicant.must("document.remove", { id: rejected.id });
    expect((await row("SELECT status, note, removed_at IS NOT NULL AS removed FROM documents WHERE id = ?", rejected.id))).toEqual({ status: "rejected", note: "Photo is unreadable", removed: 1 }); // the reviewer's note survives
    expect((await row("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'document.review' AND entity_id = ?", applicant.userId))!.n).toBe(2); // both staff decisions remain on record

    // A closed application can't have its paperwork changed.
    await admin.must("admin.provider.review", { user_id: applicant.userId, action: "suspend", reason: "Complaint under investigation" });
    expect((await applicant.call("document.remove", { id: submitted.id })).status).toBe(403);
    expect(await env.BUCKET!.head(submitted.key)).not.toBeNull();
  });

  it("shopper/driver applicants can withdraw their documents on the same terms", async () => {
    const d = await signUp("Dee Driver");
    await d.must("driver.apply", { legal_name: "Dee Driver", phone: "07700 900777", base_postcode: "RM9 5XX", vehicle: "Car" });
    const doc = await document(d, "driver");
    const keep = await document(d, "driver");
    await admin.must("admin.document.review", { id: keep.id, status: "accepted", note: "" });
    await d.must("document.remove", { id: doc.id });
    expect((await d.call("document.remove", { id: keep.id })).status).toBe(409);
    const ws = await driverWorkspace(await d.ctx());
    if (ws.profile === null) throw new Error("profile missing");
    expect(ws.documents.map((x: { id: string }) => x.id)).toEqual([keep.id]);
    expect((await overview(await admin.ctx())).counts.documents_pending).toBe((await row("SELECT COUNT(*) AS n FROM documents WHERE status = 'submitted' AND removed_at IS NULL"))!.n);
  });
});

describe("shopper/driver profile", () => {
  it("drivers can update their own contact details, vehicle and areas", async () => {
    const outsider = await signUp();
    expect((await outsider.call("driver.profile", { phone: "07700 900123", base_postcode: "RM9 5XX" })).status).toBe(404); // no driver profile
    const d = await signUp("Dee Driver");
    await d.must("driver.apply", { legal_name: "Dee Driver", phone: "07700 900777", base_postcode: "RM9 5XX", vehicle: "Car" });
    expect((await d.call("driver.profile", { phone: "not a phone", base_postcode: "RM9 5XX" })).status).toBe(422);
    expect((await d.call("driver.profile", { phone: "07700 900888", base_postcode: "ZZZ" })).status).toBe(400);
    expect((await d.call("driver.profile", { phone: "07700 900888", base_postcode: "RM9 5XX", areas: "Dagenham!" })).status).toBe(400);
    await d.must("driver.profile", { phone: "07700 900888", base_postcode: "ig11 7aa", vehicle: "Electric van", areas: "rm, ig11" });
    const saved = (await row("SELECT legal_name, phone, base_postcode, vehicle, areas, status FROM driver_profiles WHERE user_id = ?", d.userId))!;
    expect(saved).toMatchObject({ legal_name: "Dee Driver", base_postcode: "IG11 7AA", vehicle: "Electric van", status: "pending" }); // the legal name and approval state are not self-editable
    expect(String(saved.phone).replace(/\D/g, "")).toContain("7700900888");
    expect(JSON.parse(saved.areas as string)).toEqual(["RM", "IG11"]);
    await d.must("driver.profile", { phone: "07700 900888", base_postcode: "IG11 7AA" }); // optional fields can be cleared
    expect(await row("SELECT vehicle, areas FROM driver_profiles WHERE user_id = ?", d.userId)).toEqual({ vehicle: null, areas: "[]" });

    await admin.must("admin.driver.review", { user_id: d.userId, action: "reject", reason: "Licence could not be verified" });
    expect((await d.call("driver.profile", { phone: "07700 900999", base_postcode: "RM9 5XX" })).status).toBe(403);
  });
});

describe("payout holds", () => {
  it("stores why a transfer is held and shows it to the provider and to finance", async () => {
    const b = await finished();
    stripeDouble.failNext.transfer = true;
    await b.customer.must("booking.confirm", { booking_id: b.id });
    const state = await transferState(b.id);
    expect(state.transfer_status).toBe("blocked");
    expect(state.transfer_hold_reason).toContain("Insufficient");

    const earnings = await providerEarnings(await b.p.client.ctx());
    expect(earnings.items.find((i) => i.id === b.id)?.hold_reason).toContain("Insufficient");
    expect(earnings.payoutHold).toBeNull();
    expect((await getBooking(await b.p.client.ctx(), b.id)).booking.transfer_hold_reason).toContain("Insufficient");
    expect((await getBooking(await b.customer.ctx(), b.id)).booking.transfer_hold_reason).toBeNull(); // not the customer's business
    const ex = await financeExceptions(await admin.ctx());
    expect(ex.transfers.find((t) => t.id === b.id)).toMatchObject({ provider_id: b.p.client.userId, provider_hold: null });
    expect(ex.transfers.find((t) => t.id === b.id)?.hold_reason).toContain("Insufficient");
    expect(ex.failedTransfers.find((t) => t.booking_id === b.id)).toMatchObject({ status: "failed", amount_pence: 4500, attempts: 0 });
    expect(ex.failedTransfers.find((t) => t.booking_id === b.id)?.error).toContain("Insufficient");
    const listed = await staffListBookings(await admin.ctx(), { q: null, status: null, page: 1 });
    expect(listed.items.find((i) => i.id === b.id)?.transfer_hold_reason).toContain("Insufficient");

    // Once the transfer goes through, the reason is cleared everywhere.
    await admin.must("admin.booking.retryTransfer", { booking_id: b.id });
    expect(await transferState(b.id)).toEqual({ transfer_status: "transferred", transfer_hold_reason: null });
    expect((await providerEarnings(await b.p.client.ctx())).items.find((i) => i.id === b.id)?.hold_reason).toBeNull();
    const after = await financeExceptions(await admin.ctx());
    expect(after.transfers.some((t) => t.id === b.id)).toBe(false);
    expect(after.failedTransfers.some((t) => t.booking_id === b.id)).toBe(false);
  });

  it("finance can hold a provider's payouts with a reason, and releasing the hold pays exactly once", async () => {
    const b = await finished();
    const ops = await staff("operations");
    const hold = { user_id: b.p.client.userId, hold: true, reason: "Bank details are being re-verified" };
    expect((await ops.call("admin.provider.payoutHold", hold)).status).toBe(403);
    expect((await b.p.client.call("admin.provider.payoutHold", { ...hold, hold: false })).status).toBe(403);
    expect((await admin.call("admin.provider.payoutHold", { ...hold, reason: "" })).status).toBe(422); // a reason is mandatory
    expect((await admin.call("admin.provider.payoutHold", { ...hold, user_id: "usr_missing" })).status).toBe(404);
    expect((await admin.call("admin.provider.payoutHold", { ...hold, hold: false })).status).toBe(409); // nothing to release yet
    await admin.must("admin.provider.payoutHold", hold);
    expect((await admin.call("admin.provider.payoutHold", { ...hold, reason: "A different reason" })).status).toBe(409);
    expect((await row("SELECT payout_hold_reason AS reason, payout_hold_by AS by, payout_hold_at IS NOT NULL AS stamped FROM provider_profiles WHERE user_id = ?", b.p.client.userId))).toEqual({ reason: hold.reason, by: admin.userId, stamped: 1 });

    await b.customer.must("booking.confirm", { booking_id: b.id }); // the customer's confirmation is unaffected
    expect(transfersTo(b.acct)).toHaveLength(0);
    const state = await transferState(b.id);
    expect(state.transfer_status).toBe("blocked");
    expect(state.transfer_hold_reason).toContain(hold.reason);
    const earnings = await providerEarnings(await b.p.client.ctx());
    expect(earnings.payoutHold?.reason).toBe(hold.reason);
    expect(earnings.payoutHold?.since).toBeGreaterThan(0);
    expect(earnings.items.find((i) => i.id === b.id)?.hold_reason).toContain(hold.reason);
    const ex = await financeExceptions(await admin.ctx());
    expect(ex.transfers.find((t) => t.id === b.id)).toMatchObject({ provider_hold: hold.reason });
    expect(ex.transfers.find((t) => t.id === b.id)?.error).toContain(hold.reason);
    expect((await overview(await admin.ctx())).counts.providers_on_payout_hold).toBeGreaterThanOrEqual(1);
    expect((await row("SELECT body FROM notifications WHERE user_id = ? AND title = 'Your payouts are on hold'", b.p.client.userId))!.body).toBe(hold.reason);

    // Neither a manual retry nor the scheduled job gets round a staff hold.
    await admin.must("admin.booking.retryTransfer", { booking_id: b.id });
    await row("UPDATE bookings SET completed_at = ? WHERE id = ? RETURNING id", Date.now() - 3_600_000, b.id);
    await runScheduled(env);
    expect(transfersTo(b.acct)).toHaveLength(0);

    await admin.must("admin.provider.payoutHold", { user_id: b.p.client.userId, hold: false, reason: "Bank details confirmed by phone" });
    expect(transfersTo(b.acct).map((t) => t.amount)).toEqual([4500]);
    expect(await transferState(b.id)).toEqual({ transfer_status: "transferred", transfer_hold_reason: null });
    expect((await providerEarnings(await b.p.client.ctx())).payoutHold).toBeNull();
    await admin.must("admin.booking.retryTransfer", { booking_id: b.id });
    await runScheduled(env);
    expect(transfersTo(b.acct)).toHaveLength(1);
    expect((await audited("provider.payout_hold", b.p.client.userId)).map((a) => a.reason)).toEqual([hold.reason]);
    const [released] = await audited("provider.payout_release", b.p.client.userId);
    expect(released.actor_id).toBe(admin.userId);
    expect(JSON.parse(released.meta!)).toEqual({ held_for: hold.reason });
  });

  it("a hold is dropped, not left dangling, once the booking is refunded in full", async () => {
    const b = await finished();
    stripeDouble.failNext.transfer = true;
    await b.customer.must("booking.confirm", { booking_id: b.id });
    expect((await transferState(b.id)).transfer_status).toBe("blocked");
    await admin.must("admin.refund", { entity_type: "booking", entity_id: b.id, amount_gbp: "50", reason: "Work was not carried out", idem_key: uniq("k") });
    await admin.must("admin.booking.retryTransfer", { booking_id: b.id });
    expect(await transferState(b.id)).toEqual({ transfer_status: "none", transfer_hold_reason: null });
    expect(transfersTo(b.acct)).toHaveLength(0);
    expect((await financeExceptions(await admin.ctx())).transfers.some((t) => t.id === b.id)).toBe(false);
  });
});

describe("finance exceptions", () => {
  it("lists payments Stripe reported for the wrong amount or currency, with what was expected and received", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward });
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    const { id } = await customer.must("booking.create", { mode: "manual", listing_id: p.listingId, address_id: addressId, timing: "scheduled", urgent: false, date: tomorrow(), time: "10:00", description: "Test job", consent: true });
    await p.client.must("booking.offer", { offer_id: (await row("SELECT id FROM booking_offers WHERE booking_id = ? AND status = 'pending'", id))!.id, accept: true });
    const { url, paymentId } = await customer.must("booking.pay", { booking_id: id });
    const short = stripeDouble.pay(url.split("/").pop()!, { amount_total: 100 });
    await webhook("checkout.session.completed", short);
    await webhook("checkout.session.completed", short); // a redelivery is counted, not listed twice
    const ex = await financeExceptions(await admin.ctx());
    const mine = ex.mismatches.filter((m) => m.payment_id === paymentId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ entity_type: "booking", entity_id: id, expected_pence: 5000, expected_currency: "gbp", received_pence: 100, received_currency: "gbp", payment_status: "pending", occurrences: 2 });
    expect(mine[0].ref).toBe((await row("SELECT ref FROM bookings WHERE id = ?", id))!.ref);
    expect((await row("SELECT paid_pence FROM bookings WHERE id = ?", id))!.paid_pence).toBe(0);
    await expect(financeExceptions(await (await staff("operations")).ctx())).rejects.toMatchObject({ status: 403 });
  });

  it("lists cancelled bookings that still hold the customer's money, until the refund really happens", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward });
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    const { id } = await customer.must("booking.create", { mode: "manual", listing_id: p.listingId, address_id: addressId, timing: "scheduled", urgent: false, date: tomorrow(), time: "10:00", description: "Test job", consent: true });
    await p.client.must("booking.offer", { offer_id: (await row("SELECT id FROM booking_offers WHERE booking_id = ? AND status = 'pending'", id))!.id, accept: true });
    await completeCheckout((await customer.must("booking.pay", { booking_id: id })).url);
    const before = (await overview(await admin.ctx())).counts.cancelled_unrefunded;

    stripeDouble.failNext.refund = true;
    await customer.must("booking.cancel", { booking_id: id, reason: "No longer needed" });
    expect((await admin.call("admin.refund", { entity_type: "booking", entity_id: id, amount_gbp: "60", reason: "Too much", idem_key: uniq("k") })).status).toBe(400); // bounded by what is still held
    expect(await row("SELECT status, paid_pence, refunded_pence FROM bookings WHERE id = ?", id)).toEqual({ status: "cancelled", paid_pence: 5000, refunded_pence: 0 });
    const ex = await financeExceptions(await admin.ctx());
    const mine = ex.unrefundedCancellations.find((u) => u.entity_id === id);
    expect(mine).toMatchObject({ entity_type: "booking", paid_pence: 5000, refunded_pence: 0, outstanding_pence: 5000, cancel_reason: "No longer needed" });
    expect(mine?.cancelled_at).toBeGreaterThan(0);
    expect((await overview(await admin.ctx())).counts.cancelled_unrefunded).toBe(before + 1);

    // A cancelled booking that was refunded properly is not an exception.
    await admin.must("admin.refund", { entity_type: "booking", entity_id: id, amount_gbp: "50", reason: "Refund re-issued after the first attempt failed", idem_key: uniq("k") });
    expect(await row("SELECT refunded_pence, total_pence, payment_status FROM bookings WHERE id = ?", id)).toEqual({ refunded_pence: 5000, total_pence: 5000, payment_status: "refunded" });
    expect((await admin.call("admin.refund", { entity_type: "booking", entity_id: id, amount_gbp: "1", reason: "Again", idem_key: uniq("k") })).status).toBe(409); // nothing left to refund
    expect((await financeExceptions(await admin.ctx())).unrefundedCancellations.some((u) => u.entity_id === id)).toBe(false);
    expect((await overview(await admin.ctx())).counts.cancelled_unrefunded).toBe(before);
  });
});

describe("live location", () => {
  it("is dropped as soon as the provider arrives, not only when the job ends", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward });
    const customer = await signUp();
    const addressId = await addAddress(customer, z.postcode);
    const { id } = await customer.must("booking.create", { mode: "manual", listing_id: p.listingId, address_id: addressId, timing: "scheduled", urgent: false, date: tomorrow(), time: "10:00", description: "Test job", consent: true });
    await p.client.must("booking.offer", { offer_id: (await row("SELECT id FROM booking_offers WHERE booking_id = ? AND status = 'pending'", id))!.id, accept: true });
    await completeCheckout((await customer.must("booking.pay", { booking_id: id })).url);
    await p.client.must("booking.progress", { booking_id: id, to: "en_route" });
    await p.client.must("location.update", { type: "booking", id, lat: 51.54, lng: 0.13, accuracy: 10 });
    const seen = (await (await customer.get(`/api/location?type=booking&id=${id}`)).json()) as { data: { location: { lat: number } | null } };
    expect(seen.data.location?.lat).toBe(51.54);
    await p.client.must("booking.progress", { booking_id: id, to: "in_progress" });
    expect(await row("SELECT 1 AS x FROM locations WHERE entity_type = 'booking' AND entity_id = ?", id)).toBeNull();
    const after = (await (await customer.get(`/api/location?type=booking&id=${id}`)).json()) as { data: { location: unknown } };
    expect(after.data.location).toBeNull();
    expect((await p.client.call("location.update", { type: "booking", id, lat: 51.55, lng: 0.14, accuracy: 10 })).ok).toBe(false); // sharing has ended
  });
});

describe("conversations", () => {
  it("a long thread always shows its most recent messages, oldest first", async () => {
    const b = await finished();
    await b.customer.must("message.send", { type: "booking", id: b.id, body: "First message" });
    const sender = b.customer.userId;
    const base = Date.now() - 600_000;
    const inserts = Array.from({ length: 505 }, (_, i) => env.DB.prepare("INSERT INTO messages (id, entity_type, entity_id, sender_id, body, created_at) VALUES (?,?,?,?,?,?)").bind(`msg_bulk_${b.id}_${i}`, "booking", b.id, sender, `Bulk ${i}`, base + i));
    for (let i = 0; i < inserts.length; i += 50) await env.DB.batch(inserts.slice(i, i + 50));
    await b.p.client.must("message.send", { type: "booking", id: b.id, body: "The latest message" });
    const thread = await getThread(await b.customer.ctx(), "booking", b.id);
    expect(thread.messages).toHaveLength(500);
    expect(thread.messages[thread.messages.length - 1].body).toBe("The latest message");
    expect(thread.messages[0].created_at).toBeLessThanOrEqual(thread.messages[1].created_at);
    await env.DB.prepare("DELETE FROM messages WHERE id LIKE ?").bind(`msg_bulk_${b.id}_%`).run();
  });
});

describe("categories", () => {
  it("an unused category can be deleted; one that is in use can only be switched off", async () => {
    const ops = await staff("operations");
    const made = await ops.must("admin.category.save", { name: `Loft clearing ${uniq()}`, kind: "service", parent_id: "home-maintenance", active: true, bookings_enabled: true });
    expect((await (await staff("support")).call("admin.category.delete", { id: made.id })).status).toBe(403);
    expect((await ops.call("admin.category.delete", { id: "cat_missing" })).status).toBe(404);
    await ops.must("admin.category.move", { id: made.id, direction: "up" });
    expect(await audited("category.move", made.id)).toHaveLength(1);
    await ops.must("admin.category.delete", { id: made.id });
    expect(await row("SELECT 1 AS x FROM categories WHERE id = ?", made.id)).toBeNull();
    expect((await audited("category.delete", made.id))[0].actor_id).toBe(ops.userId);

    const z = zone();
    await provider(admin, { areas: z.outward, stripe: false }); // approved for, and listed under, "cleaning"
    const inUse = await ops.call("admin.category.delete", { id: "cleaning" });
    expect(inUse.status).toBe(409);
    expect(await row("SELECT 1 AS x FROM categories WHERE id = 'cleaning'")).not.toBeNull();
    expect((await ops.call("admin.category.delete", { id: "home-maintenance" })).status).toBe(409); // still has sub-categories
  });
});

describe("favicon", () => {
  it("/favicon.ico redirects to the SVG icon", async () => {
    const res = await anon().get("/favicon.ico");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/favicon.svg");
  });
});

describe("document limits", () => {
  it("caps how many documents one application can hold; withdrawn ones don't count", async () => {
    const applicant = await signUp("Doc Hoarder");
    await apply(applicant);
    const now = Date.now();
    const keys = Array.from({ length: 40 }, (_, i) => `private/document/${applicant.userId}/cap${i}.pdf`);
    const fixtures = keys.flatMap((key, i) => [
      env.DB.prepare("INSERT INTO uploads (key, user_id, purpose, visibility, content_type, size, filename, created_at, entity_type, entity_id) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(key, applicant.userId, "document", "private", "application/pdf", 10, "cap.pdf", now, "document", `doc_cap_${applicant.userId}_${i}`),
      env.DB.prepare("INSERT INTO documents (id, user_id, context, kind, upload_key, created_at) VALUES (?,?,?,?,?,?)").bind(`doc_cap_${applicant.userId}_${i}`, applicant.userId, "provider", "other", key, now),
    ]);
    for (let i = 0; i < fixtures.length; i += 40) await env.DB.batch(fixtures.slice(i, i + 40));
    const key = await upload(applicant, "document", PDF, "one-more.pdf", "application/pdf");
    const refused = await applicant.call("document.add", { context: "provider", kind: "insurance", upload_key: key });
    expect(refused.status).toBe(400);
    expect(refused.error?.message).toContain("up to 40");
    await applicant.must("document.remove", { id: `doc_cap_${applicant.userId}_0` });
    await applicant.must("document.add", { context: "provider", kind: "insurance", upload_key: key });
  });
});
