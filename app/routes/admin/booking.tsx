import { useState } from "react";
import { data as httpError, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { getBooking, staffCandidates } from "~/.server/bookings";
import { getThread } from "~/.server/comms";
import { can } from "~/.server/core";
import { q, staffCtx } from "~/.server/load";
import type { Candidate } from "~/.server/providers";
import { BookingView, type BookingData } from "~/components/booking";
import { pageTitle } from "~/components/shell";
import { ActionButton, ActionForm, Choice, DialogButton, FieldError, MoneyField, Panel, StatusBadge, TextareaField, toast } from "~/components/ui";
import { fmtShort, gbp } from "~/shared/format";

const OFFERABLE = ["matching", "unassigned"];

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "bookings.view");
  const id = args.params.id!;
  const data = await q(getBooking(ctx, id));
  // Staff who are the customer or provider on this booking use their own view of it.
  if (data.viewer !== "staff") throw httpError({ message: "Not found." }, { status: 404 });
  const caps = { manage: can(ctx.user, "bookings.manage"), refunds: can(ctx.user, "refunds"), finance: can(ctx.user, "finance") };
  const [thread, candidates] = await Promise.all([
    q(getThread(ctx, "booking", id)),
    caps.manage && OFFERABLE.includes(data.booking.status) ? q(staffCandidates(ctx, id)) : Promise.resolve<Candidate[]>([]),
  ]);
  return { data, thread, candidates, caps };
}

export const meta = () => pageTitle("Booking");

/** Statuses from which the server lets staff cancel a booking. */
const CANCELLABLE = ["matching", "unassigned", "quote_requested", "quoted", "accepted", "confirmed", "en_route", "in_progress", "disputed"];
const SHOWN_CANDIDATES = 10;
interface Caps { manage: boolean; refunds: boolean; finance: boolean }
interface TransferResult { status?: "transferred" | "blocked" | "skipped"; reason?: string }

/** Report what the transfer attempt really did. */
function announceTransfer(r: TransferResult, prefix = "") {
  if (r.status === "transferred") toast(`${prefix}The provider's share was transferred to their Stripe account.`);
  else if (r.status === "blocked") toast(`${prefix}The transfer is on hold: ${r.reason ?? "no reason was given."}`, true);
  else toast(`${prefix}No transfer was made: ${r.reason ?? "nothing was due."}`);
}

export default function AdminBooking() {
  const { data, thread, candidates, caps } = useLoaderData<typeof loader>();
  return (
    <BookingView data={data} thread={thread} back="/admin/bookings">
      <StaffTools data={data} candidates={candidates} caps={caps} />
      <Offers data={data} />
    </BookingView>
  );
}

function StaffTools({ data, candidates, caps }: { data: BookingData; candidates: Candidate[]; caps: Caps }) {
  const b = data.booking;
  const netPaid = b.paid_pence - Math.min(b.refunded_pence, b.paid_pence);
  // A cancelled booking should hold nothing: whatever is still held (tip included) can be returned. Otherwise the cap is the service total.
  const cancelled = b.status === "cancelled";
  const refundable = cancelled ? b.paid_pence + b.tip_pence - b.refunded_pence : Math.min(netPaid, b.total_pence ?? 0);
  const transferred = b.transfer_status === "transferred";
  const canAssign = caps.manage && OFFERABLE.includes(b.status);
  const canConfirm = caps.manage && b.status === "completed" && !b.customer_confirmed_at;
  const canResolve = caps.manage && b.status === "disputed";
  const canRefund = caps.refunds && Boolean(data.provider) && refundable > 0;
  const canRetry = caps.finance && Boolean(data.provider) && b.transfer_status === "blocked";
  const canCancel = caps.manage && CANCELLABLE.includes(b.status) && !transferred;
  const others = canConfirm || canResolve || canRefund || canRetry || canCancel;
  const any = canAssign || others;
  const reason = { name: "reason", label: "Reason", type: "textarea", required: true, hint: "Recorded in the audit log." } as const;

  return (
    <Panel title="Staff tools">
      <div className="stack">
        {!any && <p className="small muted">{caps.manage || caps.refunds || caps.finance ? "No staff action applies to this booking in its current state." : "Your role can view this booking but not change it."}</p>}

        {canAssign && (
          <div className="stack stack-s">
            <div className="label">Offer to a provider</div>
            {candidates.length === 0 ? (
              <p className="small muted">No provider is eligible for this booking right now — by approval, area, availability, calendar, pricing basis and the customer's price limit — or the requested time has passed.</p>
            ) : (
              <>
                {candidates.slice(0, SHOWN_CANDIDATES).map((c) => (
                  <div key={c.listing_id} className="row between nowrap-row">
                    <div className="grow">
                      <div className="strong small">{c.display_name}</div>
                      <div className="tiny muted">
                        {[c.title, c.pricing_type === "quote" || c.unit_price_pence == null ? "Quote" : `${gbp(c.unit_price_pence)}${c.pricing_type === "hourly" ? " / hr" : ""}`,
                          c.miles != null ? `${c.miles.toFixed(1)} miles in a straight line` : null, c.rating != null ? `rated ${c.rating.toFixed(1)}` : null, c.auto_accept === 1 ? "auto-accepts" : null].filter(Boolean).join(" · ")}
                      </div>
                    </div>
                    <ActionButton action="admin.booking.assign" body={{ booking_id: b.id, listing_id: c.listing_id }} className="btn btn-secondary btn-s" title={`Offer this booking to ${c.display_name}?`}
                      confirm="They receive the offer and can accept or decline it. Eligibility and the customer's price limit are checked again when you send it." confirmLabel="Send offer" success="Offer sent." ask={[reason]}>Offer</ActionButton>
                  </div>
                ))}
                {candidates.length > SHOWN_CANDIDATES && <p className="tiny muted">Showing the {SHOWN_CANDIDATES} best matches of {candidates.length}.</p>}
              </>
            )}
          </div>
        )}

        {canAssign && others && <hr />}

        {others && (
          <div className="stack stack-s">
            {canConfirm && (
              <ActionButton<TransferResult> action="admin.booking.confirm" body={{ booking_id: b.id }} className="btn btn-secondary btn-block" title="Confirm completion for the customer?"
                confirm="Use this only when the work is finished and the customer hasn't responded. It releases the provider's transfer." confirmLabel="Confirm completion" ask={[reason]}
                onDone={(r) => announceTransfer(r, "Completion confirmed. ")}>Confirm completion for customer</ActionButton>
            )}
            {canResolve && (
              <DialogButton label="Resolve review" title="Resolve this review" className="btn btn-block">
                {(close) => <ResolveForm id={b.id} refundable={caps.refunds ? refundable : 0} allowCancel={!transferred} onDone={close} />}
              </DialogButton>
            )}
            {canRetry && (
              <ActionButton<TransferResult> action="admin.booking.retryTransfer" body={{ booking_id: b.id }} className="btn btn-secondary btn-block" onDone={(r) => announceTransfer(r)}>Retry provider transfer</ActionButton>
            )}
            {canRefund && (
              <DialogButton label="Refund the customer" title="Refund the customer" className="btn btn-secondary btn-block">
                {(close) => <RefundForm entityType="booking" entityId={b.id} maxPence={refundable} onDone={close}
                  note={cancelled
                    ? `This booking is cancelled and ${gbp(refundable)} of the customer's payment is still held. The refund goes to their original payment method through Stripe.`
                    : "The refund goes to the customer's original payment method through Stripe. The agreed total is lowered by what Stripe actually returns, and any transfer already sent to the provider is reversed in proportion."} />}
              </DialogButton>
            )}
            {canCancel && (
              <ActionButton action="admin.booking.cancel" body={{ booking_id: b.id }} className="btn btn-danger btn-block" title="Cancel this booking?"
                confirm={b.paid_pence + b.tip_pence - b.refunded_pence > 0 ? `The customer and provider are told why, and ${gbp(b.paid_pence + b.tip_pence - b.refunded_pence)} is refunded to the customer.` : "The customer and provider are told why. Nothing has been charged, so there is nothing to refund."}
                confirmLabel="Cancel booking" success="Booking cancelled." ask={[{ ...reason, hint: "Shared with the customer and provider, and recorded in the audit log." }]}>Cancel booking</ActionButton>
            )}
          </div>
        )}
        {transferred && caps.manage && CANCELLABLE.includes(b.status) && <p className="tiny muted">The provider's share has already been transferred, so this booking can't be cancelled. Use a refund instead.</p>}
      </div>
    </Panel>
  );
}

function ResolveForm({ id, refundable, allowCancel, onDone }: { id: string; refundable: number; allowCancel: boolean; onDone: () => void }) {
  const [outcome, setOutcome] = useState("");
  const pick = (value: string) => ({ checked: outcome === value, onChange: () => setOutcome(value) });
  return (
    <ActionForm<{ refundedPence?: number; refundIncomplete?: boolean }> action="admin.booking.resolve" extra={{ booking_id: id }} submit="Resolve review" disabled={!outcome}
      onDone={(r) => {
        if (r.refundIncomplete) toast(`Resolved, but Stripe returned only ${gbp(r.refundedPence ?? 0)} of the refund you asked for. Check Finance before trying again.`, true);
        else toast(outcome === "cancel" ? "Booking cancelled." : r.refundedPence ? `Review resolved and ${gbp(r.refundedPence)} refunded.` : "Review resolved.");
        onDone();
      }}>
      <fieldset>
        <legend>Outcome</legend>
        <div className="stack stack-s">
          <Choice name="outcome" value="resume" title="Resume the booking" {...pick("resume")}>It returns to the stage it was at when the problem was reported.</Choice>
          <Choice name="outcome" value="complete" title="Mark as completed" {...pick("complete")}>Completion is confirmed on the customer's behalf and the provider's transfer is attempted.</Choice>
          {allowCancel && <Choice name="outcome" value="cancel" title="Cancel the booking" {...pick("cancel")}>The booking is cancelled and everything the customer paid is refunded.</Choice>}
        </div>
        <FieldError name="outcome" />
      </fieldset>
      {(outcome === "resume" || outcome === "complete") && refundable > 0 && (
        <MoneyField name="refund_gbp" label="Partial refund (optional)" hint={`Up to ${gbp(refundable)}. The agreed total is lowered by what Stripe actually returns.`} />
      )}
      <TextareaField name="reason" label="Decision and reason" required maxLength={500} hint="Sent to the customer and the provider, and recorded in the audit log." />
    </ActionForm>
  );
}

function RefundForm({ entityType, entityId, maxPence, note, onDone }: { entityType: "booking" | "order"; entityId: string; maxPence: number; note: string; onDone: () => void }) {
  // One key per opening of the dialog: submitting the same form twice can never refund twice.
  const [idemKey] = useState(() => crypto.randomUUID());
  return (
    <ActionForm<{ duplicate?: boolean }> action="admin.refund" extra={{ entity_type: entityType, entity_id: entityId, idem_key: idemKey }} submit="Issue refund" submitClass="btn btn-danger"
      onDone={(r) => { toast(r.duplicate ? "That refund had already been issued. Nothing more was refunded." : "Refund issued."); onDone(); }}>
      <p className="small soft">{note}</p>
      <MoneyField name="amount_gbp" label="Amount to refund" required hint={`Up to ${gbp(maxPence)}.`} />
      <TextareaField name="reason" label="Reason" required maxLength={500} hint="Recorded in the audit log." />
    </ActionForm>
  );
}

function Offers({ data }: { data: BookingData }) {
  return (
    <Panel title="Offers to providers" flush>
      {data.offers.length === 0 ? (
        <div className="panel-body"><p className="small muted">No provider has been offered this booking.</p></div>
      ) : (
        <div className="rows">
          {data.offers.map((o) => (
            <div key={o.id} className="row between nowrap-row" style={{ padding: "12px 18px" }}>
              <div className="grow">
                <div className="strong small">{o.rank}. {o.display_name}</div>
                <div className="tiny muted">
                  {o.unit_price_pence != null ? gbp(o.unit_price_pence) : "Quote"}
                  {o.status === "pending" && o.expires_at != null ? ` · respond by ${fmtShort(o.expires_at)}` : ""}
                </div>
              </div>
              <StatusBadge status={o.status} labels={{ queued: "Next in line", pending: "Awaiting reply" }} />
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
