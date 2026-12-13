import { useState } from "react";
import { data as httpError, Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { getBooking, staffCandidates } from "~/.server/bookings";
import { getThread } from "~/.server/comms";
import { can } from "~/.server/core";
import { q, staffCtx } from "~/.server/load";
import type { Candidate } from "~/.server/providers";
import { BookingView, QUOTE_LENGTHS, type BookingData } from "~/components/booking";
import { pageTitle } from "~/components/shell";
import { ActionButton, ActionForm, Check, Choice, DialogButton, FieldError, MoneyField, Panel, SelectField, StatusBadge, TextareaField, toast } from "~/components/ui";
import { ARRIVAL_CHOICES, durationLabel, fmtDateTime, fmtShort, gbp } from "~/shared/format";

const OFFERABLE = ["matching", "unassigned", "quote_requested", "quoted"];
/** A provider can be replaced until work starts. */
const REPLACEABLE = ["accepted", "confirmed", "en_route"];

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "bookings.view");
  const id = args.params.id!;
  const data = await q(getBooking(ctx, id));
  // Staff who are the customer or provider on this booking use their own view of it.
  if (data.viewer !== "staff") throw httpError({ message: "Not found." }, { status: 404 });
  const caps = { manage: can(ctx.user, "bookings.manage"), refunds: can(ctx.user, "refunds"), finance: can(ctx.user, "finance") };
  const b = data.booking;
  const open = caps.manage && OFFERABLE.includes(b.status);
  const quotable = open && (b.pricing_type === "quote" || b.status === "unassigned");
  const none = Promise.resolve<Candidate[]>([]);
  const [thread, candidates, quoteCandidates, recordable] = await Promise.all([
    q(getThread(ctx, "booking", id)),
    (open || (caps.manage && REPLACEABLE.includes(b.status))) && b.transfer_status !== "transferred" ? q(staffCandidates(ctx, id)) : none,
    quotable && b.pricing_type !== "quote" ? q(staffCandidates(ctx, id, { basis: "quote" })) : none,
    quotable ? q(staffCandidates(ctx, id, { basis: "quote", includeAsked: true })) : none,
  ]);
  return { data, thread, candidates, quoteCandidates, recordable, caps };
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
  const { data, thread, candidates, quoteCandidates, recordable, caps } = useLoaderData<typeof loader>();
  return (
    <BookingView data={data} thread={thread} back="/admin/bookings">
      <StaffTools data={data} candidates={candidates} quoteCandidates={quoteCandidates} recordable={recordable} caps={caps} />
      <Offers data={data} />
    </BookingView>
  );
}

function StaffTools({ data, candidates, quoteCandidates, recordable, caps }: { data: BookingData; candidates: Candidate[]; quoteCandidates: Candidate[]; recordable: Candidate[]; caps: Caps }) {
  const b = data.booking;
  const netPaid = b.paid_pence - Math.min(b.refunded_pence, b.paid_pence);
  // A cancelled booking should hold nothing: whatever is still held (tip included) can be returned. Otherwise the cap is the service total.
  const cancelled = b.status === "cancelled";
  const refundable = cancelled ? b.paid_pence + b.tip_pence - b.refunded_pence : Math.min(netPaid, b.total_pence ?? 0);
  const transferred = b.transfer_status === "transferred";
  const canAssign = caps.manage && OFFERABLE.includes(b.status);
  const canReplace = caps.manage && REPLACEABLE.includes(b.status) && !transferred && Boolean(data.provider);
  const canConfirm = caps.manage && b.status === "completed" && !b.customer_confirmed_at;
  const canResolve = caps.manage && b.status === "disputed";
  const canRefund = caps.refunds && Boolean(data.provider) && refundable > 0;
  const canRetry = caps.finance && Boolean(data.provider) && b.transfer_status === "blocked";
  const canCancel = caps.manage && CANCELLABLE.includes(b.status) && !transferred;
  const others = canConfirm || canResolve || canRefund || canRetry || canCancel || canReplace;
  const any = canAssign || others;
  const reason = { name: "reason", label: "Reason", type: "textarea", required: true, hint: "Recorded in the audit log." } as const;

  return (
    <Panel title="Staff tools">
      <div className="stack">
        {!any && <p className="small muted">{caps.manage || caps.refunds || caps.finance ? "No staff action applies to this booking in its current state." : "Your role can view this booking but not change it."}</p>}

        {canAssign && <Allocate data={data} candidates={candidates} quoteCandidates={quoteCandidates} recordable={recordable} />}

        {canAssign && others && <hr />}

        {others && (
          <div className="stack stack-s">
            {canReplace && (
              <DialogButton label="Replace the provider" title="Replace the provider" className="btn btn-secondary btn-block">
                {(close) => <ReplaceForm data={data} candidates={candidates} onDone={close} />}
              </DialogButton>
            )}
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

const candidateLine = (c: Candidate, asap: boolean) =>
  [c.title, c.pricing_type === "quote" || c.unit_price_pence == null ? "Quote" : `${gbp(c.unit_price_pence)}${c.pricing_type === "hourly" ? " / hr" : ""}`,
    c.miles != null ? `${c.miles.toFixed(1)} miles in a straight line` : null, c.rating != null ? `rated ${c.rating.toFixed(1)}` : null, c.available ? null : asap ? "offline now" : "outside usual hours"].filter(Boolean).join(" · ");

/** Contact several providers at once, as offers at a set price or as requests to quote, and record quotes given to us directly. */
function Allocate({ data, candidates, quoteCandidates, recordable }: { data: BookingData; candidates: Candidate[]; quoteCandidates: Candidate[]; recordable: Candidate[] }) {
  const b = data.booking;
  const switchable = b.pricing_type !== "quote" && b.status === "unassigned";
  const [asQuote, setAsQuote] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const quoting = b.pricing_type === "quote" || asQuote;
  const list = asQuote ? quoteCandidates : candidates;
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= 10 ? p : [...p, id]));
  const chosen = picked.filter((id) => list.some((c) => c.listing_id === id));
  const n = chosen.length;
  return (
    <div className="stack stack-s">
      <div className="label">{quoting ? "Ask providers to quote" : "Offer to providers"}</div>
      {switchable && (
        <div className="choices">
          <Choice name="ask_kind" value="offer" title="At a set price" checked={!asQuote} onChange={() => setAsQuote(false)}>The first to confirm gets the job, within the customer's budget.</Choice>
          <Choice name="ask_kind" value="quote" title="Ask for quotes" checked={asQuote} onChange={() => setAsQuote(true)}>The request becomes a quotation request the customer compares.</Choice>
        </div>
      )}
      {list.length === 0 ? (
        <p className="small muted">No other provider is eligible — by approval, area, calendar, {quoting ? "" : "pricing basis, the customer's budget, "}and business address — or the requested time has passed. Try the <Link className="link" to={`/admin/providers?category=${b.category_id}`}>provider finder</Link> to phone someone.</p>
      ) : (
        <>
          <div className="stack stack-s">
            {list.slice(0, SHOWN_CANDIDATES).map((c) => (
              <label key={c.listing_id} className="check">
                <input type="checkbox" checked={chosen.includes(c.listing_id)} onChange={() => toggle(c.listing_id)} />
                <span><span className="strong small">{c.display_name}</span><span className="tiny muted" style={{ display: "block" }}>{candidateLine(c, b.timing === "asap")}</span></span>
              </label>
            ))}
          </div>
          {list.length > SHOWN_CANDIDATES && <p className="tiny muted">Showing the {SHOWN_CANDIDATES} best matches of {list.length}.</p>}
          <div>
            <ActionButton<{ sent: number; skipped: string[] }> action="admin.booking.assign" body={{ booking_id: b.id, listing_ids: chosen, as_quote: asQuote }} disabled={n === 0} className="btn btn-secondary btn-s"
              title={quoting ? "Ask for quotes?" : "Send offers?"} confirmLabel={quoting ? "Ask to quote" : "Send offers"}
              confirm={quoting ? `${n} provider${n === 1 ? " is" : "s are"} asked to quote straight away. Each confirms their own availability.` : `${n} provider${n === 1 ? " is" : "s are"} asked straight away. The first to confirm they're available gets the job.`}
              ask={[{ name: "reason", label: "Reason", type: "textarea", required: true, hint: "Recorded in the audit log." }]}
              onDone={(r) => { setPicked([]); toast(`Sent to ${r.sent} provider${r.sent === 1 ? "" : "s"}.${r.skipped.length ? ` Not sent: ${r.skipped.join(" ")}` : ""}`, r.skipped.length > 0); }}>
              {n === 0 ? "Choose providers" : quoting ? `Ask ${n} to quote` : `Offer to ${n}`}
            </ActionButton>
          </div>
        </>
      )}
      {recordable.length > 0 && (
        <div>
          <DialogButton label="Record a quote given to us" title="Record and publish a quote" className="btn btn-ghost btn-s">
            {(close) => <RecordQuote data={data} options={recordable} onDone={close} />}
          </DialogButton>
        </div>
      )}
    </div>
  );
}

/** A price a provider gave SoConvenient directly, published for the customer to compare like any other quote. */
function RecordQuote({ data, options, onDone }: { data: BookingData; options: Candidate[]; onDone: () => void }) {
  const b = data.booking;
  const asap = b.timing === "asap";
  return (
    <ActionForm action="admin.booking.quote" extra={{ booking_id: b.id }} submit="Publish quote" success="Quote published to the customer." onDone={onDone}>
      <p className="small muted">The customer sees it anonymously next to any others and can choose it and pay.{b.pricing_type !== "quote" ? " This request becomes a quotation request." : ""} The provider is told and can change or withdraw it.</p>
      <SelectField name="listing_id" label="Provider" required defaultValue="">
        <option value="" disabled>Choose a provider</option>
        {options.map((c) => <option key={c.listing_id} value={c.listing_id}>{c.display_name} — {c.title}</option>)}
      </SelectField>
      <div className="fields-2">
        <MoneyField name="labour_gbp" label={data.materialsAllowed ? "Labour" : "Total price"} required />
        {data.materialsAllowed && <MoneyField name="materials_gbp" label="Materials (optional)" />}
        <SelectField name="duration_minutes" label="How long it takes" defaultValue="60">{QUOTE_LENGTHS.map((m) => <option key={m} value={m}>{durationLabel(m)}</option>)}</SelectField>
        {asap && (
          <SelectField name="arrival_minutes" label="Can arrive within" defaultValue="" required>
            <option value="" disabled>Choose an arrival time</option>
            {ARRIVAL_CHOICES.map((m) => <option key={m} value={m}>{durationLabel(m)}</option>)}
          </SelectField>
        )}
      </div>
      <TextareaField name="note" label="What's included (optional)" maxLength={1000} hint="Shown to the customer. No names or contact details." />
      <Check name="available" required>The provider confirmed they're available {asap ? "and can arrive in that time" : `on ${fmtDateTime(b.start_at)}`}.</Check>
      <TextareaField name="reason" label="How the quote was given" required maxLength={500} hint="For example “Phone call, 12 Dec, 14:05”. Recorded in the audit log." style={{ minHeight: 72 }} />
    </ActionForm>
  );
}

/** Take the job off its provider before work starts, optionally offering it straight to a replacement who must confirm. */
function ReplaceForm({ data, candidates, onDone }: { data: BookingData; candidates: Candidate[]; onDone: () => void }) {
  const b = data.booking;
  return (
    <ActionForm<{ sent: number; skipped: string[] }> action="admin.booking.release" extra={{ booking_id: b.id }} submit="Replace provider" submitClass="btn btn-danger"
      onDone={(r) => { toast(r.sent ? "Provider removed and the replacement asked to confirm." : `Provider removed. The booking is waiting to be allocated.${r.skipped.length ? ` ${r.skipped.join(" ")}` : ""}`); onDone(); }}>
      <p className="small soft">{data.provider?.display_name} is taken off this booking and told why. {b.paid_pence > 0 ? `The customer has paid, so a set-price replacement can cost no more than ${gbp(b.unit_price_pence)}${b.pricing_type === "hourly" ? " an hour" : ""}, and any saving is refunded.` : "The customer hasn't paid yet."}</p>
      <SelectField name="listing_id" label="Offer it to (optional)" defaultValue="">
        <option value="">Nobody yet — allocate it later</option>
        {candidates.map((c) => <option key={c.listing_id} value={c.listing_id}>{c.display_name} — {candidateLine(c, b.timing === "asap")}</option>)}
      </SelectField>
      <TextareaField name="reason" label="Reason" required maxLength={500} hint="Shared with the provider being replaced and recorded in the audit log." />
    </ActionForm>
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
                <div className="strong small">{o.rank + 1}. {o.display_name}</div>
                <div className="tiny muted">
                  {o.unit_price_pence != null ? gbp(o.unit_price_pence) : o.quote_pence != null ? `Quoted ${gbp(o.quote_pence)}` : "Quote"}
                  {o.source === "staff" ? " · allocated by staff" : ""}
                  {o.status === "pending" && o.expires_at != null ? ` · respond by ${fmtShort(o.expires_at)}` : ""}
                </div>
              </div>
              <StatusBadge status={o.status} labels={{ queued: "Next in line", pending: "Awaiting reply", ...(data.provider ? {} : { accepted: "Quoted" }) }} />
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
