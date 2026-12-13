import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { financeExceptions, listLedger, overview } from "../app/.server/admin";
import { handleApi, runScheduled } from "../app/.server/api";
import { stripeDouble } from "./stripe-double";
import { type Client, ORIGIN, addAddress, completeCheckout, openServices, provider, serviceFor, row, rows, signUp, staff, tomorrow, uniq, webhook, zone } from "./helpers";

let admin: Client;
beforeAll(async () => {
  admin = await staff("admin");
  await openServices(admin);
});

/** An accepted £50 booking with a Stripe Checkout session waiting to be paid. */
async function awaitingPayment(price = "50") {
  const z = zone();
  const p = await provider(admin, { areas: z.outward, price });
  const customer = await signUp();
  const addressId = await addAddress(customer, z.postcode);
  const { id } = await customer.must("booking.create", { ...(await serviceFor(p.listingId)), address_id: addressId, timing: "scheduled", urgent: false, date: tomorrow(), time: "10:00", description: "Test job", consent: true });
  const offer = (await row("SELECT id FROM booking_offers WHERE booking_id = ? AND status = 'pending'", id))!.id;
  await p.client.must("booking.offer", { offer_id: offer, accept: true, available: true });
  const { url, paymentId } = await customer.must("booking.pay", { booking_id: id });
  return { p, customer, id, url, paymentId: paymentId as string, sessionId: url.split("/").pop() as string };
}
async function finished(price = "50") {
  const b = await awaitingPayment(price);
  const session = await completeCheckout(b.url);
  for (const to of ["in_progress", "completed"]) await b.p.client.must("booking.progress", { booking_id: b.id, to });
  return { ...b, session, acct: (await row("SELECT stripe_account_id AS a FROM provider_profiles WHERE user_id = ?", b.p.client.userId))!.a as string };
}
const booking = (id: string) => row("SELECT status, payment_status, paid_pence, refunded_pence, total_pence, transfer_status FROM bookings WHERE id = ?", id);
const transfersTo = (acct: string) => [...stripeDouble.transfers.values()].filter((t) => t.destination === acct);

describe("Stripe webhooks", () => {
  it("rejects forged, unsigned and stale deliveries without changing anything", async () => {
    const b = await awaitingPayment();
    const session = stripeDouble.pay(b.sessionId);
    expect((await webhook("checkout.session.completed", session, { secret: "whsec_wrong" })).status).toBe(400);
    expect((await webhook("checkout.session.completed", session, { timestamp: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(400); // replay outside tolerance
    const unsigned = await handleApi(new Request(`${ORIGIN}/api/stripe/webhook`, { method: "POST", body: JSON.stringify({ id: "evt_x", type: "checkout.session.completed", data: { object: session } }) }), env);
    expect(unsigned!.status).toBe(400);
    expect(await booking(b.id)).toMatchObject({ status: "accepted", payment_status: "unpaid", paid_pence: 0 });
    expect((await webhook("checkout.session.completed", session)).status).toBe(200);
    expect(await booking(b.id)).toMatchObject({ status: "confirmed", payment_status: "paid", paid_pence: 5000 });
  });

  it("processes a replayed or duplicated event exactly once", async () => {
    const b = await awaitingPayment();
    const session = stripeDouble.pay(b.sessionId);
    const eventId = uniq("evt_dup");
    const first = await webhook("checkout.session.completed", session, { id: eventId });
    const second = await webhook("checkout.session.completed", session, { id: eventId });
    expect(await second.json()).toMatchObject({ duplicate: true });
    expect(first.status).toBe(200);
    await webhook("checkout.session.completed", session); // same session under a new event id
    await b.customer.must("payment.sync", { payment_id: b.paymentId }); // and the customer returning from Checkout
    expect((await booking(b.id))!.paid_pence).toBe(5000);
    expect(await rows("SELECT amount_pence FROM ledger WHERE entity_id = ? AND type = 'payment'", b.id)).toEqual([{ amount_pence: 5000 }]);
  });

  it("never marks a booking paid when the amount or currency doesn't match", async () => {
    const b = await awaitingPayment();
    const short = stripeDouble.pay(b.sessionId, { amount_total: 100 });
    expect((await webhook("checkout.session.completed", short)).status).toBe(200);
    expect(await booking(b.id)).toMatchObject({ status: "accepted", payment_status: "unpaid", paid_pence: 0 });
    expect(await row("SELECT reason FROM audit_log WHERE action = 'payment.mismatch' AND entity_id = ?", b.paymentId)).not.toBeNull();
    expect((await financeExceptions(await admin.ctx())).alerts.some((a) => a.entity_id === b.paymentId)).toBe(true);
    const c = await awaitingPayment();
    await webhook("checkout.session.completed", stripeDouble.pay(c.sessionId, { currency: "usd" }));
    expect((await booking(c.id))!.paid_pence).toBe(0);
  });

  it("handles expired and unpaid sessions truthfully and lets the customer try again", async () => {
    const b = await awaitingPayment();
    expect(await b.customer.must("payment.sync", { payment_id: b.paymentId })).toEqual({ status: "pending" }); // returned from Checkout without paying
    expect((await booking(b.id))!.payment_status).toBe("unpaid");
    const stranger = await signUp();
    expect((await stranger.call("payment.sync", { payment_id: b.paymentId })).status).toBe(404);
    const session = stripeDouble.sessions.get(b.sessionId)!;
    session.status = "expired";
    await webhook("checkout.session.expired", session);
    expect((await row("SELECT status FROM payments WHERE id = ?", b.paymentId))!.status).toBe("expired");
    const retry = await b.customer.must("booking.pay", { booking_id: b.id });
    expect(retry.paymentId).not.toBe(b.paymentId);
    await completeCheckout(retry.url);
    expect(await booking(b.id)).toMatchObject({ status: "confirmed", paid_pence: 5000 });
  });

  it("works from the return page alone when the webhook is delayed", async () => {
    const b = await awaitingPayment();
    stripeDouble.pay(b.sessionId);
    expect(await b.customer.must("payment.sync", { payment_id: b.paymentId })).toEqual({ status: "paid" });
    expect(await booking(b.id)).toMatchObject({ status: "confirmed", payment_status: "paid" });
  });

  it("a card dispute freezes the provider's payout until it is won", async () => {
    const b = await finished();
    const dispute = { id: uniq("dp"), object: "dispute", amount: 5000, payment_intent: b.session.payment_intent, status: "needs_response" };
    await webhook("charge.dispute.created", dispute);
    expect((await booking(b.id))!.status).toBe("disputed");
    expect((await b.customer.call("booking.confirm", { booking_id: b.id })).status).toBe(409);
    await admin.must("admin.booking.resolve", { booking_id: b.id, outcome: "complete", reason: "Work verified with photos" });
    expect((await booking(b.id))!.transfer_status).toBe("blocked"); // staff cannot pay out while the bank dispute is open
    expect(transfersTo(b.acct)).toHaveLength(0);
    await webhook("charge.dispute.closed", { ...dispute, status: "won" });
    await admin.must("admin.booking.retryTransfer", { booking_id: b.id });
    expect(transfersTo(b.acct).map((t) => t.amount)).toEqual([4500]);
  });

  it("records refunds made directly in Stripe and reverses the provider's share", async () => {
    const b = await finished("100");
    await b.customer.must("booking.confirm", { booking_id: b.id });
    const [transfer] = transfersTo(b.acct);
    expect(transfer.amount).toBe(9000);
    const charge = { id: stripeDouble.intents.get(b.session.payment_intent!)!.latest_charge, object: "charge", payment_intent: b.session.payment_intent, amount_refunded: 2000 };
    await webhook("charge.refunded", charge);
    await webhook("charge.refunded", charge); // Stripe may send it again under a new event id
    expect(await booking(b.id)).toMatchObject({ refunded_pence: 2000, payment_status: "partially_refunded" });
    expect(transfer.reversed).toBe(1800);
    expect(await rows("SELECT amount_pence FROM ledger WHERE entity_id = ? AND type = 'refund'", b.id)).toEqual([{ amount_pence: -2000 }]);
  });

  it("keeps Stripe account status in step with onboarding webhooks", async () => {
    const z = zone();
    const p = await provider(admin, { areas: z.outward, stripe: false });
    await p.client.must("stripe.onboard");
    const acct = (await row("SELECT stripe_account_id AS a FROM provider_profiles WHERE user_id = ?", p.client.userId))!.a as string;
    expect((await row("SELECT stripe_transfers_enabled AS t FROM provider_profiles WHERE user_id = ?", p.client.userId))!.t).toBe(0);
    expect((await p.client.call("stripe.dashboard")).status).toBe(400); // onboarding unfinished
    await webhook("account.updated", stripeDouble.activateAccount(acct));
    expect((await row("SELECT stripe_transfers_enabled AS t, stripe_details_submitted AS d FROM provider_profiles WHERE user_id = ?", p.client.userId))).toEqual({ t: 1, d: 1 });
    expect((await p.client.must("stripe.dashboard")).url).toContain("express");
    const second = await p.client.must("stripe.onboard");
    expect(second.url).toContain(acct); // the same account is reused, never duplicated
  });
});

describe("failures at Stripe", () => {
  it("a failed refund is surfaced as an exception and never recorded as money returned", async () => {
    const b = await finished();
    stripeDouble.failNext.refund = true;
    const key = uniq("k");
    const res = await admin.call("admin.refund", { entity_type: "booking", entity_id: b.id, amount_gbp: "10", reason: "Goodwill", idem_key: key });
    expect(res.status).toBe(502);
    expect(await booking(b.id)).toMatchObject({ refunded_pence: 0, total_pence: 5000, payment_status: "paid" });
    expect((await row("SELECT refunded_pence FROM payments WHERE id = ?", b.paymentId))!.refunded_pence).toBe(0);
    const ex = await financeExceptions(await admin.ctx());
    expect(ex.refunds.some((r) => r.entity_id === b.id && r.amount_pence === 1000)).toBe(true);
    expect(ex.alerts.some((a) => a.entity_id === b.id && a.action === "booking.refund_failed")).toBe(true);
    // A fresh attempt succeeds and is counted once.
    await admin.must("admin.refund", { entity_type: "booking", entity_id: b.id, amount_gbp: "10", reason: "Goodwill", idem_key: uniq("k") });
    expect(await booking(b.id)).toMatchObject({ refunded_pence: 1000, total_pence: 4000, payment_status: "partially_refunded" });
  });

  it("a failed transfer is held, visible to finance and retried without paying twice", async () => {
    const b = await finished();
    stripeDouble.failNext.transfer = true;
    await b.customer.must("booking.confirm", { booking_id: b.id }); // the customer's confirmation still succeeds
    expect((await booking(b.id))!.transfer_status).toBe("blocked");
    expect(transfersTo(b.acct)).toHaveLength(0);
    const ex = await financeExceptions(await admin.ctx());
    expect(ex.transfers.find((t) => t.id === b.id)?.error).toContain("Insufficient");
    const ops = await staff("operations");
    expect((await ops.call("admin.booking.retryTransfer", { booking_id: b.id })).status).toBe(403);
    await admin.must("admin.booking.retryTransfer", { booking_id: b.id });
    await admin.must("admin.booking.retryTransfer", { booking_id: b.id });
    expect(transfersTo(b.acct).map((t) => t.amount)).toEqual([4500]);
    expect((await booking(b.id))!.transfer_status).toBe("transferred");
  });

  it("the scheduled job retries held transfers and is safe to run repeatedly", async () => {
    const b = await finished();
    stripeDouble.failNext.transfer = true;
    await b.customer.must("booking.confirm", { booking_id: b.id });
    await runScheduled(env);
    expect(transfersTo(b.acct)).toHaveLength(0); // backs off rather than hammering Stripe every minute
    await row("UPDATE transfers SET updated_at = ? WHERE booking_id = ? RETURNING id", Date.now() - 16 * 60_000, b.id);
    await runScheduled(env);
    await runScheduled(env);
    expect(transfersTo(b.acct).map((t) => t.amount)).toEqual([4500]);
  });
});

describe("without Stripe credentials", () => {
  it("fails closed everywhere instead of pretending", async () => {
    const bare = { ...env, STRIPE_SECRET_KEY: undefined, STRIPE_WEBHOOK_SECRET: undefined } as unknown as Env;
    const b = await awaitingPayment();
    const call = async (c: Client, action: string, body: unknown = {}) => (await handleApi(new Request(`${ORIGIN}/api/${action}`, { method: "POST", headers: c.headers(), body: JSON.stringify(body) }), bare))!;
    expect((await call(b.customer, "booking.pay", { booking_id: b.id })).status).toBe(503);
    expect((await call(b.p.client, "stripe.onboard")).status).toBe(503);
    const hook = await handleApi(new Request(`${ORIGIN}/api/stripe/webhook`, { method: "POST", headers: { "Stripe-Signature": "t=1,v1=abc" }, body: "{}" }), bare);
    expect(hook!.status).toBe(503);
    const turnOn = await call(admin, "admin.setting.update", { key: "services_live", value: true, reason: "try" });
    expect(turnOn.status).toBe(400);
    expect(((await turnOn.json()) as { error: { message: string } }).error.message).toContain("Stripe credentials are not configured");
    expect((await booking(b.id))!.payment_status).toBe("unpaid");
  });
});

describe("finance reporting", () => {
  it("dashboard and ledger figures are derived from real records", async () => {
    const b = await finished("60");
    await b.customer.must("booking.confirm", { booking_id: b.id });
    const ledger = await listLedger(await admin.ctx(), { q: null, type: null, page: 1 });
    const mine = ledger.items.filter((l) => l.entity_id === b.id).map((l) => [l.type, l.amount_pence]);
    expect(mine).toEqual(expect.arrayContaining([["payment", 6000], ["commission", 600], ["transfer", -5400]]));
    const sums = (await row("SELECT SUM(CASE WHEN type = 'payment' THEN amount_pence ELSE 0 END) AS paid, SUM(CASE WHEN type = 'commission' THEN amount_pence ELSE 0 END) AS commission FROM ledger"))!;
    const o = await overview(await admin.ctx());
    expect(JSON.stringify(o)).toContain(String(sums.commission));
    const csv = await (await admin.get("/api/export/ledger.csv")).text();
    expect(csv.split("\r\n")[0]).toBe("date_utc,type,record,reference,amount_gbp,stripe_id,note");
    expect(csv).toContain("60.00");
    const support = await staff("support");
    await expect(listLedger(await support.ctx(), { q: null, type: null, page: 1 })).rejects.toMatchObject({ status: 403 });
  });
});
