// Stripe Connect integration: "separate charges and transfers".
// The platform takes payment with Stripe Checkout; after a service is completed and confirmed the
// provider's share is sent to their Express connected account with a Transfer. Transfers are not
// bank payouts — Stripe pays out connected accounts on its own schedule.
// Card details never touch this application. Success is only ever recorded from data fetched from,
// or signed by, Stripe — never from a browser redirect.
import Stripe from "stripe";
import { percentOf, COMMISSION_PERCENT } from "~/shared/pricing";
import { AppError, alertStaff, all, audit, auditStmt, bad, conflict, eventStmt, ledgerStmt, newId, notFound, notifyStmt, one, parseJson, run, stmt, unavailable, type Ctx } from "./core";
import { getSettings, stripeConfigured } from "./settings";

export interface PaymentRow {
  id: string;
  kind: "booking" | "booking_adjustment" | "order" | "order_adjustment";
  entity_type: "booking" | "order";
  entity_id: string;
  user_id: string;
  amount_pence: number;
  tip_pence: number;
  currency: string;
  status: "pending" | "paid" | "failed" | "expired";
  refunded_pence: number;
  disputed: number;
  stripe_session_id: string | null;
  stripe_payment_intent: string | null;
  stripe_charge: string | null;
  meta: string | null;
  created_at: number;
  paid_at: number | null;
}

export function getStripe(ctx: Pick<Ctx, "env">): Stripe {
  if (!stripeConfigured(ctx.env)) throw unavailable("Online payments aren't available yet.");
  const opts: Stripe.StripeConfig = { httpClient: Stripe.createFetchHttpClient(), maxNetworkRetries: 1 };
  if (ctx.env.STRIPE_API_HOST && ctx.env.APP_ENV !== "production") {
    const [host, port] = ctx.env.STRIPE_API_HOST.split(":");
    Object.assign(opts, { host, port: Number(port) || 80, protocol: "http" });
  }
  return new Stripe(ctx.env.STRIPE_SECRET_KEY!, opts);
}

const stripeMessage = (e: unknown) => (e instanceof Error ? e.message : "Payment provider error").slice(0, 300);

// Hooks let entity modules react to a confirmed payment without circular imports.
type PaidHook = (ctx: Ctx, payment: PaymentRow) => Promise<void>;
const paidHooks = new Map<string, PaidHook>();
export const onPaymentPaid = (kind: PaymentRow["kind"], hook: PaidHook) => void paidHooks.set(kind, hook);

export interface CheckoutRequest {
  kind: PaymentRow["kind"];
  entityType: "booking" | "order";
  entityId: string;
  ref: string;
  lines: { name: string; amountPence: number }[];
  tipPence?: number;
  returnPath: string;
  meta?: Record<string, string>;
}

/** Create a Stripe Checkout Session for an exact, server-calculated amount. */
export async function createCheckout(ctx: Ctx, req: CheckoutRequest): Promise<{ url: string; paymentId: string }> {
  const user = ctx.user!;
  const stripe = getStripe(ctx);
  const tip = req.tipPence ?? 0;
  const lines = [...req.lines, ...(tip > 0 ? [{ name: "Tip (100% to your provider)", amountPence: tip }] : [])];
  const amount = lines.reduce((s, l) => s + l.amountPence, 0);
  if (!Number.isSafeInteger(amount) || amount < 30 || lines.some((l) => !Number.isSafeInteger(l.amountPence) || l.amountPence <= 0)) {
    throw bad("This amount can't be paid online.");
  }

  // Settle any earlier unfinished attempt first so the same thing can never be paid twice.
  const pending = await all<PaymentRow>(ctx.db, "SELECT * FROM payments WHERE entity_type = ? AND entity_id = ? AND status = 'pending'", req.entityType, req.entityId);
  for (const p of pending) {
    if (!p.stripe_session_id) {
      await run(ctx.db, "UPDATE payments SET status = 'expired' WHERE id = ? AND status = 'pending'", p.id);
      continue;
    }
    const existing = await stripe.checkout.sessions.retrieve(p.stripe_session_id);
    if (existing.status === "complete") {
      await applySession(ctx, existing);
      throw conflict("A payment for this has just completed. Refresh to see the latest status.");
    }
    if (existing.status === "open") await stripe.checkout.sessions.expire(p.stripe_session_id);
    await run(ctx.db, "UPDATE payments SET status = 'expired' WHERE id = ? AND status = 'pending'", p.id);
  }

  const paymentId = newId("pay");
  await run(
    ctx.db,
    "INSERT INTO payments (id, kind, entity_type, entity_id, user_id, amount_pence, tip_pence, meta, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
    paymentId, req.kind, req.entityType, req.entityId, user.id, amount, tip, req.meta ? JSON.stringify(req.meta) : null, ctx.now,
  );
  try {
    const metadata = { payment_id: paymentId, entity_type: req.entityType, entity_id: req.entityId, ref: req.ref };
    const session = await stripe.checkout.sessions.create(
      {
        mode: "payment",
        client_reference_id: paymentId,
        customer_email: user.email,
        line_items: lines.map((l) => ({ quantity: 1, price_data: { currency: "gbp", unit_amount: l.amountPence, product_data: { name: l.name.slice(0, 120) } } })),
        success_url: `${ctx.origin}${req.returnPath}?payment=${paymentId}`,
        cancel_url: `${ctx.origin}${req.returnPath}?payment_cancelled=1`,
        expires_at: Math.floor(ctx.now / 1000) + 35 * 60,
        metadata,
        payment_intent_data: { transfer_group: req.ref, metadata },
      },
      { idempotencyKey: `checkout_${paymentId}` },
    );
    if (!session.url) throw new Error("Stripe did not return a checkout URL");
    await run(ctx.db, "UPDATE payments SET stripe_session_id = ? WHERE id = ?", session.id, paymentId);
    return { url: session.url, paymentId };
  } catch (e) {
    await run(ctx.db, "UPDATE payments SET status = 'failed' WHERE id = ? AND status = 'pending'", paymentId);
    if (e instanceof AppError) throw e;
    console.error("checkout.create failed", stripeMessage(e));
    throw new AppError(502, "We couldn't start the payment. Please try again shortly.");
  }
}

/**
 * Reconcile a Checkout Session obtained from Stripe (webhook payload or API retrieve).
 * Idempotent: the pending→paid transition happens at most once per payment.
 */
export async function applySession(ctx: Ctx, session: Stripe.Checkout.Session): Promise<void> {
  const payment = await one<PaymentRow>(ctx.db, "SELECT * FROM payments WHERE stripe_session_id = ?", session.id);
  if (!payment) return; // not one of ours
  if (session.status === "expired") {
    await run(ctx.db, "UPDATE payments SET status = 'expired' WHERE id = ? AND status = 'pending'", payment.id);
    return;
  }
  if (session.status !== "complete" || session.payment_status !== "paid") return;
  if (session.amount_total !== payment.amount_pence || session.currency !== payment.currency || session.client_reference_id !== payment.id) {
    // Never treat a mismatched amount/currency as payment for the order. Staff must investigate.
    await audit({ ...ctx, user: null }, "payment.mismatch", "payment", payment.id, "Stripe session did not match the expected amount or currency", {
      expected: payment.amount_pence, received: session.amount_total, currency: session.currency,
    });
    return;
  }
  const intent = typeof session.payment_intent === "string" ? session.payment_intent : (session.payment_intent?.id ?? null);
  const claimed = await run(ctx.db, "UPDATE payments SET status = 'paid', paid_at = ?, stripe_payment_intent = ? WHERE id = ? AND status IN ('pending','expired','failed')", ctx.now, intent, payment.id);
  if (!claimed) return; // already applied by a webhook replay or a concurrent sync

  const base = payment.amount_pence - payment.tip_pence;
  if (payment.entity_type === "booking") {
    await ctx.db.batch([
      stmt(ctx.db, "UPDATE bookings SET paid_pence = paid_pence + ?, tip_pence = tip_pence + ?, payment_status = CASE WHEN refunded_pence > 0 THEN 'partially_refunded' ELSE 'paid' END, status = CASE WHEN status = 'accepted' THEN 'confirmed' ELSE status END WHERE id = ?", base, payment.tip_pence, payment.entity_id),
      ledgerStmt(ctx, `payment:${payment.id}`, "payment", "booking", payment.entity_id, payment.amount_pence, intent),
      eventStmt(ctx, "booking", payment.entity_id, "payment_received", null, payment.user_id),
    ]);
    const b = await one<{ status: string; provider_id: string | null; ref: string; total_pence: number | null; paid_pence: number; refunded_pence: number }>(ctx.db, "SELECT status, provider_id, ref, total_pence, paid_pence, refunded_pence FROM bookings WHERE id = ?", payment.entity_id);
    if (b?.status === "cancelled") await refundEntity(ctx, "booking", payment.entity_id, payment.amount_pence, "Payment arrived after cancellation", `late:${payment.id}`, null);
    else if (b) {
      if (b.provider_id) await notifyStmt(ctx, b.provider_id, "Booking paid", `Booking ${b.ref} is paid and confirmed.`, `/provider/jobs/${payment.entity_id}`, "payment.received").run();
      const excess = b.paid_pence - b.refunded_pence - (b.total_pence ?? 0);
      if (excess > 0) await refundEntity(ctx, "booking", payment.entity_id, excess, "Overpayment returned", `overpay:${payment.id}`, null);
      // An extra payment can be the last thing a confirmed job was waiting for before the provider is paid.
      if (b.status === "completed") await settleBooking(ctx, payment.entity_id);
    }
  } else {
    await ctx.db.batch([
      stmt(ctx.db, "UPDATE orders SET paid_pence = paid_pence + ?, payment_status = 'paid', placed_at = COALESCE(placed_at, ?), status = CASE WHEN status = 'pending_payment' THEN 'placed' ELSE status END WHERE id = ?", payment.amount_pence, ctx.now, payment.entity_id),
      ledgerStmt(ctx, `payment:${payment.id}`, "payment", "order", payment.entity_id, payment.amount_pence, intent),
      eventStmt(ctx, "order", payment.entity_id, "payment_received", null, payment.user_id),
    ]);
    const o = await one<{ status: string }>(ctx.db, "SELECT status FROM orders WHERE id = ?", payment.entity_id);
    if (o?.status === "cancelled") {
      await refundEntity(ctx, "order", payment.entity_id, payment.amount_pence, "Payment arrived after cancellation", `late:${payment.id}`, null);
      return;
    }
  }
  const hook = paidHooks.get(payment.kind);
  if (hook) await hook(ctx, { ...payment, status: "paid", stripe_payment_intent: intent });
  if (payment.entity_type === "order") {
    const o = await one<{ total_pence: number; paid_pence: number; refunded_pence: number }>(ctx.db, "SELECT total_pence, paid_pence, refunded_pence FROM orders WHERE id = ?", payment.entity_id);
    // An adjustment paid after its substitution lapsed leaves the customer overpaid: return it at once.
    if (o && payment.kind === "order_adjustment" && o.paid_pence - o.refunded_pence > o.total_pence) {
      await refundEntity(ctx, "order", payment.entity_id, o.paid_pence - o.refunded_pence - o.total_pence, "Overpayment returned", `overpay:${payment.id}`, null);
    }
  }
}

/** Called when the customer returns from Checkout: asks Stripe directly for the session state. */
export async function syncPayment(ctx: Ctx, paymentId: string): Promise<{ status: string }> {
  const payment = await one<PaymentRow>(ctx.db, "SELECT * FROM payments WHERE id = ? AND user_id = ?", paymentId, ctx.user!.id);
  if (!payment) throw notFound();
  if (payment.status === "pending" && payment.stripe_session_id) {
    await applySession(ctx, await getStripe(ctx).checkout.sessions.retrieve(payment.stripe_session_id));
  }
  const fresh = await one<{ status: string }>(ctx.db, "SELECT status FROM payments WHERE id = ?", paymentId);
  return { status: fresh?.status ?? payment.status };
}

// Refunds -------------------------------------------------------------------
async function refreshEntityPaymentStatus(ctx: Ctx, entityType: "booking" | "order", entityId: string) {
  const paidExpr = entityType === "booking" ? "paid_pence + tip_pence" : "paid_pence";
  await run(
    ctx.db,
    `UPDATE ${entityType === "booking" ? "bookings" : "orders"} SET payment_status = CASE
       WHEN ${paidExpr} = 0 THEN 'unpaid' WHEN refunded_pence >= ${paidExpr} THEN 'refunded'
       WHEN refunded_pence > 0 THEN 'partially_refunded' ELSE 'paid' END WHERE id = ?`,
    entityId,
  );
}

async function refundPayment(ctx: Ctx, payment: PaymentRow, amountPence: number, reason: string, idemKey: string, actorId: string | null): Promise<boolean> {
  const refundId = newId("rfd");
  const inserted = await run(
    ctx.db,
    "INSERT OR IGNORE INTO refunds (id, payment_id, amount_pence, reason, idem_key, created_by, created_at) VALUES (?,?,?,?,?,?,?)",
    refundId, payment.id, amountPence, reason, idemKey, actorId, ctx.now,
  );
  if (!inserted) {
    const prior = await one<{ status: string }>(ctx.db, "SELECT status FROM refunds WHERE idem_key = ?", idemKey);
    return prior?.status !== "failed"; // duplicate request: report the original outcome, do nothing twice
  }
  // Reserve the amount atomically so concurrent refunds can never exceed what was paid.
  const reserved = await run(ctx.db, "UPDATE payments SET refunded_pence = refunded_pence + ? WHERE id = ? AND status = 'paid' AND refunded_pence + ? <= amount_pence", amountPence, payment.id, amountPence);
  if (!reserved) {
    await run(ctx.db, "UPDATE refunds SET status = 'failed', error = ? WHERE id = ?", "Exceeds the refundable amount", refundId);
    return false;
  }
  try {
    const refund = await getStripe(ctx).refunds.create(
      { payment_intent: payment.stripe_payment_intent!, amount: amountPence, metadata: { refund_id: refundId, entity_id: payment.entity_id } },
      { idempotencyKey: `refund_${refundId}` },
    );
    if (refund.status === "failed" || refund.status === "canceled") throw new Error(`Stripe refund ${refund.status}`);
    const table = payment.entity_type === "booking" ? "bookings" : "orders";
    await ctx.db.batch([
      stmt(ctx.db, "UPDATE refunds SET status = 'succeeded', stripe_refund_id = ? WHERE id = ?", refund.id, refundId),
      stmt(ctx.db, `UPDATE ${table} SET refunded_pence = refunded_pence + ? WHERE id = ?`, amountPence, payment.entity_id),
      ledgerStmt(ctx, `refund:${refundId}`, "refund", payment.entity_type, payment.entity_id, -amountPence, refund.id, reason),
      eventStmt(ctx, payment.entity_type, payment.entity_id, "refund_issued", reason, actorId),
    ]);
    await refreshEntityPaymentStatus(ctx, payment.entity_type, payment.entity_id);
    return true;
  } catch (e) {
    await ctx.db.batch([
      stmt(ctx.db, "UPDATE refunds SET status = 'failed', error = ? WHERE id = ?", stripeMessage(e), refundId),
      stmt(ctx.db, "UPDATE payments SET refunded_pence = refunded_pence - ? WHERE id = ?", amountPence, payment.id),
    ]);
    console.error("refund failed", refundId, stripeMessage(e));
    return false;
  }
}

/**
 * Refund up to `amountPence` across an entity's paid payments (newest first).
 * `key` makes the whole operation idempotent. Returns what was actually refunded.
 */
export async function refundEntity(ctx: Ctx, entityType: "booking" | "order", entityId: string, amountPence: number, reason: string, key: string, actorId: string | null): Promise<{ refundedPence: number; complete: boolean }> {
  if (!Number.isSafeInteger(amountPence) || amountPence <= 0) return { refundedPence: 0, complete: true };
  const payments = await all<PaymentRow>(ctx.db, "SELECT * FROM payments WHERE entity_type = ? AND entity_id = ? AND status = 'paid' ORDER BY created_at DESC", entityType, entityId);
  let left = amountPence;
  let refunded = 0;
  for (const p of payments) {
    if (left <= 0) break;
    const prior = await one<{ amount_pence: number; status: string }>(ctx.db, "SELECT amount_pence, status FROM refunds WHERE idem_key = ?", `${key}:${p.id}`);
    if (prior) {
      // This exact refund was already requested: count it, never repeat it.
      if (prior.status !== "failed") {
        left -= prior.amount_pence;
        refunded += prior.amount_pence;
      }
      continue;
    }
    const take = Math.min(left, p.amount_pence - p.refunded_pence);
    if (take <= 0) continue;
    if (await refundPayment(ctx, p, take, reason, `${key}:${p.id}`, actorId)) {
      left -= take;
      refunded += take;
    }
  }
  if (entityType === "booking" && refunded > 0) await reverseTransferFor(ctx, entityId, refunded, key);
  if (left > 0) {
    await audit({ ...ctx, user: null }, "refund.incomplete", entityType, entityId, reason, { requested: amountPence, refunded });
    await alertStaff(ctx, "refunds", "A refund did not complete", `A ${entityType} refund is still owed to the customer: ${reason}`, "/admin/finance");
  }
  return { refundedPence: refunded, complete: left <= 0 };
}

// Transfers to providers -------------------------------------------------------
interface SettleBooking {
  id: string; ref: string; provider_id: string | null; status: string; customer_confirmed_at: number | null;
  labour_pence: number | null; materials_pence: number; total_pence: number | null; tip_pence: number; paid_pence: number; refunded_pence: number;
  transfer_status: string;
}

interface TransferRow { id: string; status: string; amount_pence: number; attempts: number; updated_at: number }

/** Net figures for a booking after refunds: what was kept, the 10% commission and the provider's share. */
export function netSplit(b: { labour_pence: number | null; materials_pence: number; total_pence: number | null; tip_pence: number; paid_pence: number; refunded_pence: number }, materialsCommissionable: boolean) {
  // Invariant: every partial refund also lowers the agreed total, so amount due = total − (paid − refunded).
  const total = b.total_pence ?? 0;
  const serviceRefunded = Math.min(b.refunded_pence, b.paid_pence);
  const net = Math.max(0, Math.min(total, b.paid_pence - serviceRefunded));
  const tipKept = Math.max(0, b.tip_pence - Math.max(0, b.refunded_pence - b.paid_pence));
  const commissionable = (b.labour_pence ?? 0) + (materialsCommissionable ? b.materials_pence : 0);
  const netCommissionable = total > 0 ? Math.floor((commissionable * net + Math.floor(total / 2)) / total) : 0;
  const commission = percentOf(netCommissionable, COMMISSION_PERCENT);
  return { net, commission, entitlement: net - commission, tip: tipKept, transfer: net - commission + tipKept };
}

/**
 * Send the provider's entitlement once every prerequisite is real: work completed, completion
 * confirmed, funds captured in full, no open dispute and a connected account able to receive it.
 */
export async function settleBooking(ctx: Ctx, bookingId: string): Promise<{ status: "transferred" | "blocked" | "skipped"; reason?: string }> {
  const b = await one<SettleBooking>(ctx.db, "SELECT * FROM bookings WHERE id = ?", bookingId);
  if (!b || !b.provider_id) throw notFound();
  if (b.transfer_status === "transferred" || b.transfer_status === "reversed") return { status: "skipped", reason: "Already settled." };
  // The reason a transfer is held is stored with the booking, so the provider and finance staff see what is holding it.
  const block = async (reason: string) => {
    await run(ctx.db, "UPDATE bookings SET transfer_status = 'blocked', transfer_hold_reason = ? WHERE id = ? AND transfer_status IN ('none','blocked')", reason.slice(0, 300), bookingId);
    return { status: "blocked" as const, reason };
  };
  // Once nothing is owed any more (e.g. refunded in full), an earlier hold no longer applies.
  const nothingOwed = async (reason: string) => {
    await run(ctx.db, "UPDATE bookings SET transfer_status = 'none', transfer_hold_reason = NULL WHERE id = ? AND transfer_status = 'blocked'", bookingId);
    return { status: "skipped" as const, reason };
  };
  if (b.status !== "completed" || !b.customer_confirmed_at) return { status: "skipped", reason: "Completion has not been confirmed." };
  const netPaid = b.paid_pence - Math.min(b.refunded_pence, b.paid_pence);
  if (netPaid <= 0) return nothingOwed("No captured funds.");
  if (netPaid < (b.total_pence ?? 0)) return block(HOLD_UNPAID);
  const disputed = await one(ctx.db, "SELECT 1 FROM payments WHERE entity_type = 'booking' AND entity_id = ? AND disputed = 1", bookingId);
  if (disputed) return block("A card dispute is open on this booking.");
  const provider = await one<{ stripe_account_id: string | null; stripe_transfers_enabled: number; payout_hold_reason: string | null }>(ctx.db, "SELECT stripe_account_id, stripe_transfers_enabled, payout_hold_reason FROM provider_profiles WHERE user_id = ?", b.provider_id);
  if (provider?.payout_hold_reason) return block(`${STAFF_HOLD_PREFIX}${provider.payout_hold_reason}`);
  if (!provider?.stripe_account_id || !provider.stripe_transfers_enabled) return block("The provider has not finished Stripe onboarding.");
  if (!stripeConfigured(ctx.env)) return block("Stripe is not configured.");

  const settings = await getSettings(ctx.db);
  const split = netSplit(b, settings.commission_on_materials === "yes");
  if (split.transfer <= 0) return nothingOwed("Nothing is owed after refunds.");

  // One transfer row per booking (UNIQUE), and one caller per attempt: the claim below is atomic, so concurrent
  // confirmations, webhooks and retries can never send two transfers for the same job.
  const created = await run(ctx.db, "INSERT OR IGNORE INTO transfers (id, booking_id, provider_id, amount_pence, created_at, updated_at) VALUES (?,?,?,?,?,?)", newId("trf"), bookingId, b.provider_id, split.transfer, ctx.now, ctx.now);
  let row = (await one<TransferRow>(ctx.db, "SELECT id, status, amount_pence, attempts, updated_at FROM transfers WHERE booking_id = ?", bookingId))!;
  if (!created) {
    if (row.status === "succeeded") return { status: "skipped", reason: "Already settled." };
    if (row.status === "failed") {
      // A new attempt gets a new Stripe idempotency key; Stripe replays the stored error for a reused one.
      const claimed = await one<TransferRow>(ctx.db, "UPDATE transfers SET status = 'pending', attempts = attempts + 1, amount_pence = ?, error = NULL, updated_at = ? WHERE id = ? AND status = 'failed' RETURNING id, status, amount_pence, attempts, updated_at", split.transfer, ctx.now, row.id);
      if (!claimed) return { status: "blocked", reason: "A transfer attempt is already in progress." };
      row = claimed;
    } else {
      // Still 'pending': another request is mid-flight, or an earlier one died before recording the outcome.
      if (row.updated_at > ctx.now - 10 * 60_000) return { status: "blocked", reason: "A transfer attempt is already in progress." };
      if (row.amount_pence !== split.transfer) return block("An earlier transfer attempt did not finish and the amount has since changed. Check Stripe before retrying.");
      // Replay the same attempt with the same key: Stripe returns the original transfer if it was created.
      const claimed = await run(ctx.db, "UPDATE transfers SET updated_at = ? WHERE id = ? AND status = 'pending' AND updated_at = ?", ctx.now, row.id, row.updated_at);
      if (!claimed) return { status: "blocked", reason: "A transfer attempt is already in progress." };
    }
  }

  try {
    const stripe = getStripe(ctx);
    const payments = await all<PaymentRow>(ctx.db, "SELECT * FROM payments WHERE entity_type = 'booking' AND entity_id = ? AND status = 'paid' ORDER BY created_at", bookingId);
    // Tie the transfer to the customer's charge when one charge covers it, so it does not depend on the platform's available balance.
    let source: string | undefined;
    const covering = payments.find((p) => p.amount_pence - p.refunded_pence >= split.transfer);
    if (covering?.stripe_payment_intent) {
      const intent = await stripe.paymentIntents.retrieve(covering.stripe_payment_intent);
      source = typeof intent.latest_charge === "string" ? intent.latest_charge : intent.latest_charge?.id;
    }
    const transfer = await stripe.transfers.create(
      { amount: split.transfer, currency: "gbp", destination: provider.stripe_account_id, transfer_group: b.ref, metadata: { booking_id: bookingId, ref: b.ref }, ...(source ? { source_transaction: source } : {}) },
      { idempotencyKey: `transfer_${row.id}_${row.attempts}` },
    );
    await ctx.db.batch([
      stmt(ctx.db, "UPDATE transfers SET status = 'succeeded', stripe_transfer_id = ?, amount_pence = ?, updated_at = ? WHERE id = ?", transfer.id, split.transfer, ctx.now, row.id),
      stmt(ctx.db, "UPDATE bookings SET transfer_status = 'transferred', transfer_hold_reason = NULL, commission_pence = ?, entitlement_pence = ? WHERE id = ?", split.commission, split.entitlement, bookingId),
      ledgerStmt(ctx, `transfer:${row.id}`, "transfer", "booking", bookingId, -split.transfer, transfer.id),
      ledgerStmt(ctx, `commission:${bookingId}`, "commission", "booking", bookingId, split.commission),
      eventStmt(ctx, "booking", bookingId, "provider_transfer", null, null),
      notifyStmt(ctx, b.provider_id, "Payment transferred", `Your share for booking ${b.ref} has been transferred to your Stripe account.`, "/provider/earnings"),
    ]);
    return { status: "transferred" };
  } catch (e) {
    await run(ctx.db, "UPDATE transfers SET status = 'failed', error = ?, updated_at = ? WHERE id = ?", stripeMessage(e), ctx.now, row.id);
    await alertStaff(ctx, "finance", "A provider transfer failed", `Booking ${b.ref}: ${stripeMessage(e)}`, "/admin/finance");
    return block(stripeMessage(e));
  }
}

/**
 * Housekeeping: retry payouts that were held (e.g. Stripe balance not yet available). Each retry is idempotent.
 * Holds that only a later event can lift are left alone, so they never crowd out the ones a retry can fix:
 * a staff hold is retried when staff release it, missing onboarding when Stripe reports the account active, and an
 * unpaid balance when the customer's payment arrives (`applySession` settles a completed booking as soon as it is paid).
 */
export async function retryBlockedTransfers(ctx: Ctx): Promise<void> {
  const held = await all<{ id: string }>(
    ctx.db,
    `SELECT b.id FROM bookings b JOIN provider_profiles p ON p.user_id = b.provider_id LEFT JOIN transfers t ON t.booking_id = b.id
     WHERE b.transfer_status = 'blocked' AND b.status = 'completed' AND b.customer_confirmed_at IS NOT NULL AND (t.id IS NULL OR t.updated_at < ?)
     AND p.payout_hold_reason IS NULL AND p.stripe_transfers_enabled = 1 AND (b.transfer_hold_reason IS NULL OR b.transfer_hold_reason != ?)
     ORDER BY b.completed_at LIMIT 10`,
    ctx.now - 15 * 60_000, HOLD_UNPAID);
  for (const b of held) await settleBooking(ctx, b.id);
}

/** Held because the customer still owes part of the agreed total. Only their payment lifts it. */
export const HOLD_UNPAID = "The agreed total has not been paid in full.";
export const STAFF_HOLD_PREFIX = "SoConvenient has put payouts to this provider on hold: ";

/** Re-run settlement for a provider's held bookings, e.g. after staff release a hold. Every prerequisite is checked again. */
export async function settleHeldFor(ctx: Ctx, providerId: string): Promise<void> {
  const blocked = await all<{ id: string }>(ctx.db, "SELECT id FROM bookings WHERE provider_id = ? AND transfer_status = 'blocked' ORDER BY completed_at LIMIT 20", providerId);
  for (const b of blocked) await settleBooking(ctx, b.id);
}

/** After a refund on a settled booking, pull back the provider's proportional share. */
async function reverseTransferFor(ctx: Ctx, bookingId: string, refundedPence: number, key: string) {
  const t = await one<{ id: string; amount_pence: number; reversed_pence: number; stripe_transfer_id: string | null; status: string }>(ctx.db, "SELECT * FROM transfers WHERE booking_id = ?", bookingId);
  if (!t || t.status !== "succeeded" || !t.stripe_transfer_id) return;
  const b = await one<{ paid_pence: number; tip_pence: number }>(ctx.db, "SELECT paid_pence, tip_pence FROM bookings WHERE id = ?", bookingId);
  const gross = (b?.paid_pence ?? 0) + (b?.tip_pence ?? 0);
  if (gross <= 0) return;
  const share = Math.min(t.amount_pence - t.reversed_pence, Math.floor((t.amount_pence * refundedPence + Math.floor(gross / 2)) / gross));
  if (share <= 0) return;
  try {
    const reversal = await getStripe(ctx).transfers.createReversal(t.stripe_transfer_id, { amount: share, metadata: { booking_id: bookingId } }, { idempotencyKey: `reversal_${t.id}_${key}` });
    await ctx.db.batch([
      stmt(ctx.db, "UPDATE transfers SET reversed_pence = reversed_pence + ?, updated_at = ? WHERE id = ?", share, ctx.now, t.id),
      stmt(ctx.db, "UPDATE bookings SET transfer_status = CASE WHEN ? >= ? THEN 'reversed' ELSE transfer_status END WHERE id = ?", t.reversed_pence + share, t.amount_pence, bookingId),
      ledgerStmt(ctx, `reversal:${t.id}:${key}`, "transfer_reversal", "booking", bookingId, share, reversal.id),
      ledgerStmt(ctx, `commission_adj:${bookingId}:${key}`, "commission", "booking", bookingId, -(refundedPence - share), null, "Commission returned with refund"),
    ]);
  } catch (e) {
    await audit({ ...ctx, user: null }, "transfer.reversal_failed", "booking", bookingId, stripeMessage(e), { share });
  }
}

// Connect onboarding -------------------------------------------------------------
async function saveAccountState(ctx: Ctx, account: Stripe.Account) {
  await run(
    ctx.db,
    "UPDATE provider_profiles SET stripe_details_submitted = ?, stripe_transfers_enabled = ?, stripe_payouts_enabled = ?, updated_at = ? WHERE stripe_account_id = ?",
    account.details_submitted ? 1 : 0, account.capabilities?.transfers === "active" ? 1 : 0, account.payouts_enabled ? 1 : 0, ctx.now, account.id,
  );
  if (account.capabilities?.transfers === "active") {
    const blocked = await all<{ id: string }>(ctx.db, "SELECT b.id FROM bookings b JOIN provider_profiles p ON p.user_id = b.provider_id WHERE p.stripe_account_id = ? AND b.transfer_status = 'blocked' LIMIT 20", account.id);
    for (const b of blocked) await settleBooking(ctx, b.id);
  }
}

export async function connectOnboard(ctx: Ctx): Promise<{ url: string }> {
  const user = ctx.user!;
  const stripe = getStripe(ctx);
  const p = await one<{ stripe_account_id: string | null; type: string; status: string }>(ctx.db, "SELECT stripe_account_id, type, status FROM provider_profiles WHERE user_id = ?", user.id);
  if (!p || p.status !== "approved") throw bad("Your provider application must be approved first.");
  let accountId = p.stripe_account_id;
  try {
    if (!accountId) {
      const account = await stripe.accounts.create(
        { type: "express", country: "GB", email: user.email, business_type: p.type === "company" ? "company" : "individual", capabilities: { card_payments: { requested: true }, transfers: { requested: true } }, metadata: { provider_id: user.id } },
        { idempotencyKey: `account_${user.id}` },
      );
      accountId = account.id;
      await run(ctx.db, "UPDATE provider_profiles SET stripe_account_id = ?, updated_at = ? WHERE user_id = ? AND stripe_account_id IS NULL", accountId, ctx.now, user.id);
    }
    const link = await stripe.accountLinks.create({ account: accountId, type: "account_onboarding", refresh_url: `${ctx.origin}/provider/earnings?stripe=refresh`, return_url: `${ctx.origin}/provider/earnings?stripe=return` });
    return { url: link.url };
  } catch (e) {
    if (e instanceof AppError) throw e;
    console.error("connect onboarding failed", stripeMessage(e));
    throw new AppError(502, "We couldn't reach Stripe to start onboarding. Please try again shortly.");
  }
}

export async function connectRefresh(ctx: Ctx): Promise<{ connected: boolean }> {
  const p = await one<{ stripe_account_id: string | null }>(ctx.db, "SELECT stripe_account_id FROM provider_profiles WHERE user_id = ?", ctx.user!.id);
  if (!p?.stripe_account_id) return { connected: false };
  try {
    await saveAccountState(ctx, await getStripe(ctx).accounts.retrieve(p.stripe_account_id));
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError(502, "We couldn't check your Stripe account just now.");
  }
  return { connected: true };
}

export async function connectDashboard(ctx: Ctx): Promise<{ url: string }> {
  const p = await one<{ stripe_account_id: string | null; stripe_details_submitted: number }>(ctx.db, "SELECT stripe_account_id, stripe_details_submitted FROM provider_profiles WHERE user_id = ?", ctx.user!.id);
  if (!p?.stripe_account_id || !p.stripe_details_submitted) throw bad("Finish Stripe onboarding first.");
  try {
    return { url: (await getStripe(ctx).accounts.createLoginLink(p.stripe_account_id)).url };
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError(502, "We couldn't open your Stripe dashboard just now.");
  }
}

// Webhooks ----------------------------------------------------------------------
async function paymentByIntent(ctx: Ctx, intent: string | null | undefined) {
  return intent ? one<PaymentRow>(ctx.db, "SELECT * FROM payments WHERE stripe_payment_intent = ?", intent) : null;
}
const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : (v?.id ?? null));

async function handleEvent(ctx: Ctx, event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.expired":
      await applySession(ctx, event.data.object);
      break;
    case "checkout.session.async_payment_failed":
      await run(ctx.db, "UPDATE payments SET status = 'failed' WHERE stripe_session_id = ? AND status = 'pending'", event.data.object.id);
      break;
    case "charge.refunded": {
      // Reconcile refunds issued outside the application (e.g. from the Stripe Dashboard).
      const charge = event.data.object;
      const payment = await paymentByIntent(ctx, idOf(charge.payment_intent));
      if (!payment) break;
      const extra = Math.min(charge.amount_refunded, payment.amount_pence) - payment.refunded_pence;
      if (extra <= 0) break;
      const refundId = newId("rfd");
      const inserted = await run(ctx.db, "INSERT OR IGNORE INTO refunds (id, payment_id, amount_pence, reason, status, idem_key, created_at) VALUES (?,?,?,?,'succeeded',?,?)", refundId, payment.id, extra, "Refund recorded from Stripe", `external:${charge.id}:${charge.amount_refunded}`, ctx.now);
      if (!inserted) break;
      const table = payment.entity_type === "booking" ? "bookings" : "orders";
      await ctx.db.batch([
        stmt(ctx.db, "UPDATE payments SET refunded_pence = refunded_pence + ? WHERE id = ?", extra, payment.id),
        stmt(ctx.db, `UPDATE ${table} SET refunded_pence = refunded_pence + ? WHERE id = ?`, extra, payment.entity_id),
        ledgerStmt(ctx, `refund:${refundId}`, "refund", payment.entity_type, payment.entity_id, -extra, charge.id, "Refund recorded from Stripe"),
        eventStmt(ctx, payment.entity_type, payment.entity_id, "refund_issued", "Refund recorded from Stripe", null),
      ]);
      await refreshEntityPaymentStatus(ctx, payment.entity_type, payment.entity_id);
      if (payment.entity_type === "booking") await reverseTransferFor(ctx, payment.entity_id, extra, `external:${charge.id}:${charge.amount_refunded}`);
      break;
    }
    case "refund.updated":
    case "refund.failed": {
      const refund = event.data.object;
      if (refund.status !== "failed") break;
      const row = await one<{ id: string; payment_id: string; amount_pence: number }>(ctx.db, "UPDATE refunds SET status = 'failed', error = 'Stripe reported the refund failed' WHERE stripe_refund_id = ? AND status = 'succeeded' RETURNING id, payment_id, amount_pence", refund.id);
      if (!row) break;
      const payment = (await one<PaymentRow>(ctx.db, "SELECT * FROM payments WHERE id = ?", row.payment_id))!;
      const table = payment.entity_type === "booking" ? "bookings" : "orders";
      await ctx.db.batch([
        stmt(ctx.db, "UPDATE payments SET refunded_pence = refunded_pence - ? WHERE id = ?", row.amount_pence, payment.id),
        stmt(ctx.db, `UPDATE ${table} SET refunded_pence = refunded_pence - ? WHERE id = ?`, row.amount_pence, payment.entity_id),
        ledgerStmt(ctx, `refund_failed:${row.id}`, "refund", payment.entity_type, payment.entity_id, row.amount_pence, refund.id, "Refund failed at Stripe"),
        auditStmt({ ...ctx, user: null }, "refund.failed", payment.entity_type, payment.entity_id, "Stripe reported the refund failed", { refund: row.id }),
      ]);
      await refreshEntityPaymentStatus(ctx, payment.entity_type, payment.entity_id);
      await alertStaff(ctx, "refunds", "A refund failed at Stripe", `A ${payment.entity_type} refund Stripe had accepted was later reported as failed.`, "/admin/finance");
      break;
    }
    case "charge.dispute.created":
    case "charge.dispute.closed": {
      const dispute = event.data.object;
      const payment = await paymentByIntent(ctx, idOf(dispute.payment_intent));
      if (!payment) break;
      if (event.type === "charge.dispute.created") {
        await ctx.db.batch([
          stmt(ctx.db, "UPDATE payments SET disputed = 1 WHERE id = ?", payment.id),
          ledgerStmt(ctx, `dispute:${dispute.id}`, "dispute", payment.entity_type, payment.entity_id, -dispute.amount, dispute.id, "Card dispute opened"),
          eventStmt(ctx, payment.entity_type, payment.entity_id, "card_dispute_opened", null, null),
          auditStmt({ ...ctx, user: null }, "payment.dispute_opened", payment.entity_type, payment.entity_id, "Card dispute opened at Stripe", { dispute: dispute.id }),
        ]);
        if (payment.entity_type === "booking") {
          await run(ctx.db, "UPDATE bookings SET status_before_dispute = status, status = 'disputed' WHERE id = ? AND status NOT IN ('cancelled','disputed')", payment.entity_id);
        }
      } else if (dispute.status === "won") {
        await ctx.db.batch([
          stmt(ctx.db, "UPDATE payments SET disputed = 0 WHERE id = ?", payment.id),
          ledgerStmt(ctx, `dispute_won:${dispute.id}`, "dispute", payment.entity_type, payment.entity_id, dispute.amount, dispute.id, "Card dispute won"),
          eventStmt(ctx, payment.entity_type, payment.entity_id, "card_dispute_won", null, null),
        ]);
      }
      break;
    }
    case "account.updated":
      await saveAccountState(ctx, event.data.object);
      break;
    default:
      break;
  }
}

/** Verify the signature over the raw body, de-duplicate by event id, then reconcile. */
export async function handleWebhook(ctx: Ctx, request: Request): Promise<Response> {
  if (!stripeConfigured(ctx.env)) return new Response("Stripe is not configured", { status: 503 });
  const signature = request.headers.get("Stripe-Signature");
  const body = await request.text();
  let event: Stripe.Event;
  try {
    if (!signature) throw new Error("Missing signature");
    event = await getStripe(ctx).webhooks.constructEventAsync(body, signature, ctx.env.STRIPE_WEBHOOK_SECRET!, undefined, Stripe.createSubtleCryptoProvider());
  } catch {
    return new Response("Invalid signature", { status: 400 });
  }
  const fresh = await run(ctx.db, "INSERT OR IGNORE INTO stripe_events (id, type, received_at) VALUES (?,?,?)", event.id, event.type, ctx.now);
  if (!fresh) return Response.json({ received: true, duplicate: true });
  try {
    await handleEvent(ctx, event);
  } catch (e) {
    // Let Stripe retry: forget the event id so the retry is processed.
    await run(ctx.db, "DELETE FROM stripe_events WHERE id = ?", event.id);
    console.error("webhook handling failed", event.type, stripeMessage(e));
    return new Response("Handler error", { status: 500 });
  }
  return Response.json({ received: true });
}

export const paymentMeta = (p: PaymentRow) => parseJson<Record<string, string>>(p.meta, {});
