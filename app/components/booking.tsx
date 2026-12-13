// The booking page, shared by the customer, the assigned (or offered) provider and staff.
// It renders exactly what the server returned for this viewer; every button calls a real action.
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import type { getBooking } from "~/.server/bookings";
import { ARRIVAL_CHOICES, BOOKING_STATUS, PAYMENT_STATUS, bookingKind, durationLabel, fmtDateTime, fmtShort, fmtTime, gbp } from "~/shared/format";
import { Icon, Stars } from "./icons";
import { AddressBlock, EVENT_LABELS, LocationCard, LocationSharer, PaymentsPanel, startCheckout, usePaymentReturn } from "./job";
import { ActionButton, ActionForm, Badge, Check, DialogButton, FileLinks, MoneyField, Notice, PageHead, Panel, SelectField, StatusBadge, TextareaField, Thread, Timeline, Uploader, useLiveRefresh, type ThreadData } from "./ui";

export type BookingData = Awaited<ReturnType<typeof getBooking>>;

const STAGES = ["Requested", "Provider found", "Confirmed", "On the way", "In progress", "Completed"];
const STAGE_OF: Record<string, number> = { matching: 0, unassigned: 0, quote_requested: 0, quoted: 0, accepted: 1, confirmed: 2, en_route: 3, in_progress: 4, completed: 6 };
const LIVE = new Set(["matching", "unassigned", "quote_requested", "quoted", "accepted", "confirmed", "en_route", "in_progress"]);

export function BookingView({ data, thread, back, children }: { data: BookingData; thread: ThreadData | null; back: string; children?: ReactNode }) {
  const { booking: b, viewer } = data;
  const checking = usePaymentReturn();
  useLiveRefresh(15_000, LIVE.has(b.status));
  const stage = STAGE_OF[b.status];
  const open = ["matching", "unassigned", "quote_requested", "quoted"].includes(b.status); // nobody has the job yet
  const pending = data.revisions.find((r) => r.status === "proposed" && (r.kind === "change" || viewer === "offered")) ?? null;
  const requestPhotos = data.photos.filter((p) => p.purpose === "booking_photo").map((p) => p.key);
  const evidence = data.photos.filter((p) => p.purpose === "evidence").map((p) => p.key);
  const when = b.timing === "asap" && (open || b.total_pence == null) ? "As soon as possible"
    : b.timing === "asap" && b.status === "accepted" ? `As soon as possible, by ${fmtDateTime(b.start_at)}`
    : b.pricing_type === "quote" && open ? fmtDateTime(b.start_at) // how long it takes is part of each quote
    : `${fmtDateTime(b.start_at)} – ${fmtTime(b.end_at)}`;
  const length = b.pricing_type === "hourly" && b.hours_x2 ? durationLabel(b.hours_x2 * 30)
    : !open && b.total_pence != null ? `About ${durationLabel(Math.round((b.end_at - b.start_at) / 60_000))}`
    : b.pricing_type === "quote" ? (viewer === "customer" ? "Given with each quote" : "Set by the quote")
    : data.listing ? `About ${durationLabel(data.listing.duration_minutes)}` : "Confirmed by your provider";
  return (
    <div className="stack stack-l">
      <PageHead back={back} backLabel={viewer === "customer" ? "Your bookings" : viewer === "staff" ? "All bookings" : "Your jobs"} title={data.category} sub={`Booking ${b.ref} · ${bookingKind(b)}`}
        actions={<StatusBadge status={b.status === "accepted" && b.paid_pence > 0 ? "awaiting_approval" : b.status} labels={BOOKING_STATUS} />} />
      {stage != null && (
        <ol className="steps" aria-label="Progress">
          {STAGES.map((s, i) => <li key={s} className={i < stage ? "done" : i === stage ? "now done" : undefined}><span>{s}</span></li>)}
        </ol>
      )}
      {checking && <Notice tone="info">Checking your payment with Stripe…</Notice>}
      <div className="split">
        <div className="stack stack-l">
          {viewer === "customer" && <CustomerActions data={data} pending={pending} />}
          {(viewer === "provider" || viewer === "offered") && <ProviderActions data={data} pending={pending} />}
          {viewer === "staff" && data.revisions.length > 0 && (
            <Panel title="Quotes and price changes" flush>
              <div className="rows">{data.revisions.map((rev) => <div key={rev.id} style={{ padding: "16px 18px" }}><RevisionCard rev={rev} respond={false} /></div>)}</div>
            </Panel>
          )}
          <Panel title="Details">
            <dl className="dl">
              {data.listing && (viewer === "staff" || b.pricing_type !== "quote") && <><dt>{viewer === "staff" ? "Listing" : "Your listing"}</dt><dd>{data.listing.title}</dd></>}
              <dt>When</dt><dd>{when}</dd>
              <dt>Length</dt><dd>{length}</dd>
              <dt>Where</dt><dd>{b.address ? <AddressBlock address={b.address} directions={viewer === "provider" && ["confirmed", "en_route", "in_progress"].includes(b.status)} /> : <>{b.area} <span className="muted small">— full address shared once the job is yours</span></>}</dd>
              <dt>Request</dt><dd style={{ whiteSpace: "pre-wrap" }}>{b.description}</dd>
              {b.cancel_reason && <><dt>Cancelled</dt><dd>{b.cancel_reason}</dd></>}
            </dl>
            {requestPhotos.length > 0 && <div style={{ marginTop: 16 }}><div className="label" style={{ marginBottom: 8 }}>Customer photos</div><FileLinks keys={requestPhotos} /></div>}
            {evidence.length > 0 && <div style={{ marginTop: 16 }}><div className="label" style={{ marginBottom: 8 }}>Completion photos</div><FileLinks keys={evidence} /></div>}
          </Panel>
          {thread && viewer !== "offered" && (
            <Panel title="Messages"><Thread type="booking" id={b.id} thread={thread} now={data.now} closedNote="Messages open once a provider has confirmed the job." /></Panel>
          )}
          {viewer !== "offered" && <Panel title="Activity"><Timeline events={data.events} labels={EVENT_LABELS} /></Panel>}
        </div>
        <aside className="stack sticky">
          <PricePanel data={data} />
          <PeoplePanel data={data} />
          {viewer === "customer" && <div><Link className="link small" to={`/support?booking=${b.id}`}>Get help with this booking</Link></div>}
          {viewer === "provider" && <LocationSharer type="booking" id={b.id} active={b.status === "en_route"} />}
          {(viewer === "customer" || viewer === "staff") && <LocationCard location={data.location} now={data.now} expected={b.status === "en_route"} who="Your provider" />}
          {(viewer === "customer" || viewer === "staff") && <PaymentsPanel payments={data.payments} />}
          {data.cases.length > 0 && (
            <Panel title="Support cases" flush>
              <div className="rows">
                {data.cases.map((c) => (
                  <Link key={c.id} className="rowlink" to={viewer === "staff" ? `/admin/support/${c.id}` : `/account/support/${c.id}`}>
                    <span className="strong small">{c.ref}</span><StatusBadge status={c.status} /><Icon name="chevron-right" size={18} className="chev" />
                  </Link>
                ))}
              </div>
            </Panel>
          )}
          {children}
        </aside>
      </div>
    </div>
  );
}

function PricePanel({ data }: { data: BookingData }) {
  const { booking: b, viewer } = data;
  const basis = b.pricing_type === "hourly" ? "Hourly rate" : b.pricing_type === "fixed" ? "Fixed price" : "Quote";
  // A fixed price can be changed later with the customer's approval (or lowered by a staff refund); show that movement.
  const changed = b.pricing_type === "fixed" && b.unit_price_pence != null && b.total_pence != null && b.materials_pence === 0 ? b.total_pence - b.unit_price_pence : 0;
  const partPaid = b.total_pence != null && b.paid_pence > 0 && b.due_pence > 0 && b.status !== "cancelled";
  return (
    <Panel title="Price" actions={b.total_pence == null ? undefined : partPaid ? <Badge tone="yellow">Balance due</Badge> : <StatusBadge status={b.payment_status} labels={PAYMENT_STATUS} />}>
      <div className="sums">
        {b.unit_price_pence != null
          ? <div><span className="muted">{basis}</span><span className="num">{gbp(b.unit_price_pence)}{b.pricing_type === "hourly" ? " / hr" : ""}</span></div>
          : b.total_pence == null && <div><span className="muted">{basis}</span><span>{b.pricing_type === "quote" ? "To be quoted" : "Set when a provider confirms"}</span></div>}
        {changed !== 0 && <div><span className="muted">{changed > 0 ? "Approved price change" : "Price reduction"}</span><span className="num">{changed > 0 ? "+" : "−"}{gbp(Math.abs(changed))}</span></div>}
        {b.max_price_pence != null && <div><span className="muted">{b.paid_pence > 0 ? "Replacement price limit" : viewer === "customer" ? "Your budget" : "Customer's budget"}{b.pricing_type === "hourly" ? " (per hour)" : ""}</span><span className="num">{gbp(b.max_price_pence)}</span></div>}
        {b.total_pence != null && b.materials_pence > 0 && (
          <>
            <div><span className="muted">Labour</span><span className="num">{gbp(b.labour_pence)}</span></div>
            <div><span className="muted">Materials</span><span className="num">{gbp(b.materials_pence)}</span></div>
          </>
        )}
        {b.total_pence != null && <div className="total"><span>Total</span><span className="num">{gbp(b.total_pence)}</span></div>}
        {b.tip_pence > 0 && <div><span className="muted">Tip</span><span className="num">{gbp(b.tip_pence)}</span></div>}
        {(viewer === "customer" || viewer === "staff") && b.paid_pence > 0 && <div><span className="muted">Paid</span><span className="num">{gbp(b.paid_pence + b.tip_pence)}</span></div>}
        {b.refunded_pence > 0 && <div><span className="muted">Refunded</span><span className="num">{gbp(b.refunded_pence)}</span></div>}
        {(viewer === "customer" || viewer === "staff") && b.total_pence != null && b.due_pence > 0 && b.status !== "cancelled" && <div className="strong"><span>Due now</span><span className="num">{gbp(b.due_pence)}</span></div>}
      </div>
      {viewer === "customer" && b.total_pence == null && b.paid_pence === 0 && <p className="small muted" style={{ marginTop: 12 }}>Nothing is charged until a provider confirms and you choose to pay.</p>}
      {data.providerNet && b.total_pence != null && b.status !== "cancelled" && (
        <div className="sums" style={{ marginTop: 16, paddingTop: 16, borderTop: "1px solid var(--line)" }}>
          <div className="label">{viewer === "staff" ? "Provider settlement" : "Your earnings"}</div>
          <div><span className="muted">Paid by customer (net of refunds)</span><span className="num">{gbp(data.providerNet.net)}</span></div>
          <div><span className="muted">SoConvenient commission (10%)</span><span className="num">−{gbp(data.providerNet.commission)}</span></div>
          {data.providerNet.tip > 0 && <div><span className="muted">Tip (100% yours)</span><span className="num">{gbp(data.providerNet.tip)}</span></div>}
          <div className="strong"><span>{b.transfer_status === "transferred" ? "Transferred" : "To transfer"}</span><span className="num">{gbp(data.providerNet.transfer)}</span></div>
          {b.transfer_status && <div><span className="muted">Payout</span><StatusBadge status={b.transfer_status} labels={{ none: "Not due yet", blocked: "On hold", transferred: "Sent to Stripe", reversed: "Reversed" }} /></div>}
          {b.transfer_status === "blocked" && b.transfer_hold_reason && <p className="small soft">{b.transfer_hold_reason}</p>}
        </div>
      )}
    </Panel>
  );
}

function PeoplePanel({ data }: { data: BookingData }) {
  const { provider, customer, viewer } = data;
  if (viewer === "customer") {
    if (!provider) return null;
    return (
      <Panel title="Your provider">
        <dl className="dl">
          <dt>Name</dt><dd className="strong">{provider.display_name}</dd>
          {provider.legal_name !== provider.display_name && <><dt>Legal name</dt><dd>{provider.legal_name}</dd></>}
          <dt>Trading as</dt><dd>{provider.type === "company" ? "A registered company" : "A sole trader"}</dd>
          {provider.company_number && <><dt>Company no.</dt><dd>{provider.company_number}</dd></>}
          {provider.business_address && <><dt>Address</dt><dd style={{ whiteSpace: "pre-wrap" }}>{provider.business_address}</dd></>}
        </dl>
        <p className="small muted" style={{ marginTop: 12 }}>An independent business approved by SoConvenient. They supply this service to you; contact them through the messages on this page.</p>
      </Panel>
    );
  }
  return (
    <Panel title={viewer === "staff" ? "People" : "Customer"}>
      <dl className="dl">
        <dt>Customer</dt><dd>{customer?.name}{customer?.business_name ? ` · ${customer.business_name}` : ""}</dd>
        {customer?.phone && <><dt>Phone</dt><dd><a className="link" href={`tel:${customer.phone.replace(/\s/g, "")}`}>{customer.phone}</a></dd></>}
        {viewer === "staff" && <><dt>Provider</dt><dd>{provider ? <Link className="link" to={`/admin/applications/provider/${provider.user_id}`}>{provider.display_name}</Link> : "Not assigned"}{provider?.phone ? ` · ${provider.phone}` : ""}</dd></>}
      </dl>
    </Panel>
  );
}

type Revision = BookingData["revisions"][number];

function RevisionCard({ rev, respond }: { rev: Revision; respond: boolean }) {
  const total = rev.labour_pence + rev.materials_pence;
  return (
    <div className="stack">
      <div className="row between"><b>{rev.provider ? `${rev.provider}: ` : ""}{rev.kind === "quote" ? "Quote" : "Proposed new price"}{rev.status !== "proposed" ? ` (${rev.status})` : ""}</b><span className="muted small">{fmtShort(rev.created_at)}</span></div>
      <div className="sums">
        {rev.materials_pence > 0 && <><div><span className="muted">Labour</span><span className="num">{gbp(rev.labour_pence)}</span></div><div><span className="muted">Materials</span><span className="num">{gbp(rev.materials_pence)}</span></div></>}
        <div className="total"><span>Total</span><span className="num">{gbp(total)}</span></div>
      </div>
      <Promise arrival={rev.arrival_minutes} duration={rev.duration_minutes} />
      {rev.note && <p className="soft small" style={{ whiteSpace: "pre-wrap" }}>{rev.note}</p>}
      {respond && (
        <div className="row">
          <ActionButton action="booking.revision.respond" body={{ revision_id: rev.id, accept: true }} className="btn" success="New price approved.">Approve new price</ActionButton>
          <ActionButton action="booking.revision.respond" body={{ revision_id: rev.id, accept: false }} className="btn btn-secondary" confirm="Decline this change? The agreed price stays as it is." confirmLabel="Decline">Decline</ActionButton>
        </div>
      )}
    </div>
  );
}

/** What a quote commits to besides the price. */
function Promise({ arrival, duration }: { arrival: number | null; duration: number | null }) {
  const parts = [arrival != null ? `Can arrive within ${durationLabel(arrival)}` : null, duration != null ? `about ${durationLabel(duration)} of work` : null].filter(Boolean).join(", ");
  return parts ? <p className="small muted">{parts.charAt(0).toUpperCase() + parts.slice(1)}</p> : null;
}

/** Quotes side by side, cheapest first. Providers stay anonymous until one is chosen. */
function QuoteList({ quotes, asap }: { quotes: BookingData["quotes"]; asap: boolean }) {
  return (
    <div className="stack">
      <p className="soft">{quotes.length === 1 ? "You have one quote so far." : `You have ${quotes.length} quotes to compare.`} Each provider has confirmed they're available. You'll see who they are and can check everything before you pay.</p>
      <ul className="quotes">
        {quotes.map((q) => (
          <li key={q.id} className="card stack stack-s">
            <div className="row between"><h3>{q.label}</h3><span className="price-l num">{gbp(q.labour_pence + q.materials_pence)}</span></div>
            {q.materials_pence > 0 && <p className="small muted num">Labour {gbp(q.labour_pence)} + materials {gbp(q.materials_pence)}</p>}
            <div className="row row-s small">{q.rating != null ? <><Stars value={q.rating} size={14} /><span className="strong num">{q.rating.toFixed(1)}</span><span className="muted">({q.review_count})</span></> : <span className="muted">No reviews yet</span>}<span className="muted">· {q.completed} completed {q.completed === 1 ? "job" : "jobs"}</span></div>
            <Promise arrival={q.arrival_minutes} duration={q.duration_minutes} />
            {q.note && <p className="soft small" style={{ whiteSpace: "pre-wrap" }}>{q.note}</p>}
            <p className="tiny muted">{asap ? `Open until ${fmtShort(q.valid_until)}` : "Open until the job is due to start"}</p>
            <div className="row">
              <ActionButton action="booking.revision.respond" body={{ revision_id: q.id, accept: true }} className="btn btn-s" title={`Choose ${q.label}?`} confirmLabel="Choose this quote" success="Quote chosen. Check the details, then pay to confirm."
                confirm={`${gbp(q.labour_pence + q.materials_pence)} in total. The job goes to this provider and the other quotes are closed. Nothing is charged until you pay.`}>Choose</ActionButton>
              <ActionButton action="booking.revision.respond" body={{ revision_id: q.id, accept: false }} className="btn btn-ghost btn-s" title={`Decline ${q.label}?`} confirm="They can send you a different price while your request is open." confirmLabel="Decline quote" success="Quote declined.">Decline</ActionButton>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PayBox({ data }: { data: BookingData }) {
  const b = data.booking;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tip, setTip] = useState("");
  if (!data.paymentsOpen) return <Notice tone="warn">Online payment isn't available at the moment, so this booking can't be paid for yet. Nothing has been charged.</Notice>;
  const first = b.paid_pence === 0;
  async function pay() {
    setBusy(true);
    setError(null);
    const res = await startCheckout("booking.pay", { booking_id: b.id, tip_gbp: tip });
    if (!res.redirected) { setError(res.error); setBusy(false); }
  }
  return (
    <div className="stack">
      {data.tipsEnabled && (
        <div className="field" style={{ maxWidth: 220 }}>
          <label htmlFor="tip">Add a tip (optional)</label>
          <div className="input-money"><span aria-hidden="true">£</span><input id="tip" className="input" inputMode="decimal" placeholder="0.00" value={tip} onChange={(e) => setTip(e.target.value)} /></div>
          <span className="hint">All of it goes to your provider.</span>
        </div>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="row">
        <button type="button" className="btn" onClick={pay} disabled={busy}>{busy && <span className="spinner" />}Pay {gbp(b.due_pence)}{first ? " to confirm" : ""}</button>
        <span className="small muted">You'll pay on Stripe's checkout page.</span>
      </div>
    </div>
  );
}

function CancelButton({ id, label = "Cancel booking", note }: { id: string; label?: string; note: string }) {
  return (
    <ActionButton action="booking.cancel" body={{ booking_id: id }} className="btn btn-danger" title="Cancel this booking?" confirm={note} confirmLabel="Cancel booking" success="Booking cancelled."
      ask={[{ name: "reason", label: "Reason", type: "textarea", required: true, placeholder: "Let the other person know why" }]}>{label}</ActionButton>
  );
}
function ProblemButton({ id }: { id: string }) {
  return (
    <ActionButton action="booking.dispute" body={{ booking_id: id }} className="btn btn-secondary" title="Report a problem" success="Reported. SoConvenient will review this booking."
      confirm="This pauses the booking and any payout while SoConvenient reviews what happened. We'll reply in your support inbox." confirmLabel="Send report"
      ask={[{ name: "reason", label: "What went wrong?", type: "textarea", required: true }]}>Report a problem</ActionButton>
  );
}

function CustomerActions({ data, pending }: { data: BookingData; pending: Revision | null }) {
  const b = data.booking;
  const rate = b.pricing_type === "hourly";
  const cancelNote = b.paid_pence > 0 ? "You'll be refunded in full to your original payment method." : "Nothing has been charged.";
  return (
    <Panel title="What happens next">
      <div className="stack">
        {b.status === "matching" && <>
          <Notice tone="info" icon="clock">{b.urgent ? "We've asked several providers who take emergencies. The first to confirm gets the job." : "We're asking approved providers to confirm they're free."} We'll notify you as soon as someone does. {b.paid_pence > 0 ? "You've already paid, and you'll approve the new provider before anything goes ahead." : "Nothing is charged until then."}</Notice>
          <div className="row"><CancelButton id={b.id} note={cancelNote} /></div>
        </>}
        {b.status === "unassigned" && <>
          <Notice tone="info" icon="clock">{b.paid_pence > 0 ? "Our team is finding a replacement provider. You've already paid; you'll approve whoever we find before anything goes ahead, and you can cancel for a full refund." : "Nobody has been able to take this yet, so our team is looking for someone. You haven't been charged. You can also search again yourself."}</Notice>
          {b.paid_pence === 0 && <ActionForm action="booking.rematch" extra={{ booking_id: b.id }} submit="Search again" submitClass="btn btn-secondary" success="Looking for another provider.">
            {b.pricing_type !== "quote" && <MoneyField name="max_price_gbp" label={rate ? "Highest hourly rate (optional)" : "Your budget (optional)"} hint="Leave empty to ask any available provider. You'll see their price before paying." defaultValue={b.max_price_pence != null ? (b.max_price_pence / 100).toFixed(2) : ""} />}
          </ActionForm>}
          <div className="row"><CancelButton id={b.id} note={cancelNote} />{b.paid_pence === 0 && <Link className="link" to="/request">Send a custom request instead</Link>}</div>
        </>}
        {(b.status === "quote_requested" || b.status === "quoted") && <>
          {data.quotes.length > 0 ? <QuoteList quotes={data.quotes} asap={b.timing === "asap"} /> : <Notice tone="info" icon="clock">We've asked approved providers to quote. We'll notify you as each one arrives, and nothing is charged unless you accept one and pay.</Notice>}
          <div className="row"><ActionButton action="booking.rematch" body={{ booking_id: b.id }} success="We're asking more providers.">Ask more providers</ActionButton><CancelButton id={b.id} note={cancelNote} /></div>
        </>}
        {pending && <RevisionCard rev={pending} respond />}
        {b.status === "accepted" && b.paid_pence > 0 && <>
          <Notice tone="warn" icon="info">Your original provider can't do this job. {data.provider?.display_name ?? "A new approved provider"} has confirmed they can{b.timing === "asap" ? ` be with you by ${fmtTime(b.start_at)}` : ` do it at ${fmtDateTime(b.start_at)}`}. Check their details on this page, then approve them or ask for someone else. Nothing goes ahead until you decide.</Notice>
          {b.due_pence > 0 ? <><p className="soft">Their price leaves {gbp(b.due_pence)} to pay. Paying approves them.</p><PayBox data={data} /></>
            : b.paid_pence - b.refunded_pence > (b.total_pence ?? 0) && <p className="soft">Their price is lower, so {gbp(b.paid_pence - b.refunded_pence - (b.total_pence ?? 0))} is refunded when you approve.</p>}
          <div className="row">
            {b.due_pence === 0 && <ActionButton action="booking.replacement" body={{ booking_id: b.id, approve: true }} className="btn" success="Approved. Your booking is confirmed.">Approve {data.provider?.display_name ?? "provider"}</ActionButton>}
            <ActionButton action="booking.replacement" body={{ booking_id: b.id, approve: false }} className="btn btn-secondary" title="Ask for someone else?" confirm="Our team will find another approved provider and ask you to approve them. Your payment stays safe; you can still cancel for a full refund." confirmLabel="Ask for someone else" success="Our team is finding someone else.">Ask for someone else</ActionButton>
            <CancelButton id={b.id} note={cancelNote} />
          </div>
        </>}
        {b.status === "accepted" && b.paid_pence === 0 && <>
          <p className="soft">{data.provider?.display_name ?? "Your provider"} has confirmed they're available{b.timing === "asap" ? ` and can be with you by ${fmtTime(b.start_at)}` : ` for ${fmtDateTime(b.start_at)}`}. Check their details on this page. The booking isn't confirmed until payment succeeds.</p>
          <PayBox data={data} />
          <div className="row"><CancelButton id={b.id} note={cancelNote} /></div>
        </>}
        {["confirmed", "en_route", "in_progress"].includes(b.status) && <>
          <Notice tone="ok">{b.status === "confirmed" ? `Confirmed for ${fmtDateTime(b.start_at)}.` : b.status === "en_route" ? "Your provider is on the way." : "Work is in progress."}</Notice>
          {b.due_pence > 0 && <><p className="soft">An approved price change leaves {gbp(b.due_pence)} to pay.</p><PayBox data={data} /></>}
          <div className="row">{b.status === "confirmed" && <CancelButton id={b.id} note={cancelNote} />}<ProblemButton id={b.id} /></div>
        </>}
        {b.status === "completed" && <>
          {b.due_pence > 0 && <><p className="soft">There's {gbp(b.due_pence)} left to pay for an approved price change.</p><PayBox data={data} /></>}
          {!b.customer_confirmed_at ? <>
            <p className="soft">{data.provider?.display_name ?? "Your provider"} marked the work as completed on {fmtShort(b.completed_at)}. Confirming releases their payment.</p>
            <div className="row">
              <ActionButton action="booking.confirm" body={{ booking_id: b.id }} className="btn" confirm="Confirm the work is finished to your satisfaction? This releases payment to the provider." confirmLabel="Confirm completion" success="Completion confirmed.">Confirm completion</ActionButton>
              <ProblemButton id={b.id} />
            </div>
          </> : <Notice tone="ok">You confirmed this work as complete on {fmtShort(b.customer_confirmed_at)}.</Notice>}
          <ReviewBox data={data} />
        </>}
        {b.status === "disputed" && <Notice tone="warn">This booking is being reviewed by SoConvenient. Payouts are paused until it's resolved. Follow the conversation in your support case.</Notice>}
        {b.status === "cancelled" && <Notice>This booking was cancelled{b.refunded_pence > 0 ? ` and ${gbp(b.refunded_pence)} was refunded to your original payment method` : b.paid_pence === 0 ? " before any payment was taken" : ""}.</Notice>}
      </div>
    </Panel>
  );
}

function ReviewBox({ data }: { data: BookingData }) {
  const [rating, setRating] = useState(0);
  const r = data.review;
  if (r) {
    return (
      <div className="stack stack-s">
        <div className="row between"><b>Your review</b><Stars value={r.rating} /></div>
        {r.body && <p className="soft" style={{ whiteSpace: "pre-wrap" }}>{r.body}</p>}
        {r.status !== "published" && <span className="small muted">This review is currently hidden by moderators.</span>}
      </div>
    );
  }
  return (
    <ActionForm action="booking.review" extra={{ booking_id: data.booking.id, rating }} submit="Post review" submitClass={data.booking.customer_confirmed_at ? "btn" : "btn btn-secondary"} success="Review posted." disabled={rating === 0}>
      <fieldset>
        <legend>Rate {data.provider?.display_name ?? "your provider"}</legend>
        <div className="rating-input">
          {[1, 2, 3, 4, 5].map((n) => (
            <label key={n} className={n <= rating ? "on" : undefined}>
              <input type="radio" name="rating_choice" value={n} checked={rating === n} onChange={() => setRating(n)} />
              <svg width="32" height="32" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.7l5.9-.8L12 3.500Z" /></svg>
              <span className="sr-only">{n} star{n > 1 ? "s" : ""}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <TextareaField name="body" label="Your review (optional)" maxLength={2000} placeholder="What was it like working with them?" />
    </ActionForm>
  );
}

function RevisionForm({ data, onDone }: { data: BookingData; onDone?: () => void }) {
  const b = data.booking;
  return (
    <ActionForm action="booking.revision.propose" extra={{ booking_id: b.id }} submit="Request price change" success="Sent to the customer for approval." onDone={onDone}>
      <div className="fields-2">
        <MoneyField name="labour_gbp" label={data.materialsAllowed ? "Labour" : "Total price"} required defaultValue={b.labour_pence != null ? (b.labour_pence / 100).toFixed(2) : ""} />
        {data.materialsAllowed && <MoneyField name="materials_gbp" label="Materials (optional)" defaultValue={b.materials_pence ? (b.materials_pence / 100).toFixed(2) : ""} />}
      </div>
      <TextareaField name="note" label="Note to the customer" maxLength={1000} placeholder="Why the price needs to change" />
      <p className="small muted">SoConvenient keeps 10% commission from the amount the customer pays{data.materialsAllowed ? "" : "; materials can't be itemised separately yet, so include everything in one price"}. The customer must approve before anything changes.</p>
    </ActionForm>
  );
}

/** The provider's own word that they can do this job, and when they can be there for as-soon-as-possible work. */
function AvailabilityFields({ data }: { data: BookingData }) {
  const b = data.booking;
  const asap = b.timing === "asap";
  return (
    <>
      {asap && (
        <SelectField name="arrival_minutes" label="How soon can you be there?" defaultValue="" required>
          <option value="" disabled>Choose an arrival time</option>
          {ARRIVAL_CHOICES.map((m) => <option key={m} value={m}>Within {durationLabel(m)}</option>)}
        </SelectField>
      )}
      <Check name="available" required>{asap ? "I'm free and can do this job in that time" : `I'm free on ${fmtDateTime(b.start_at)} and can do this job`}</Check>
    </>
  );
}

export const QUOTE_LENGTHS = [30, 60, 90, 120, 180, 240, 360, 480, 600, 720, 1440];

function QuoteForm({ data, last, onDone }: { data: BookingData; last: Revision | null; onDone?: () => void }) {
  const usual = last?.duration_minutes ?? data.listing?.duration_minutes ?? 60;
  const lengths = QUOTE_LENGTHS.includes(usual) ? QUOTE_LENGTHS : [...QUOTE_LENGTHS, usual].sort((a, b) => a - b);
  const pounds = (p: number | null | undefined) => (p ? (p / 100).toFixed(2) : "");
  return (
    <ActionForm action="booking.revision.propose" extra={{ booking_id: data.booking.id }} submit={last ? "Send new quote" : "Send quote"} success="Quote sent to the customer." onDone={onDone}>
      <div className="fields-2">
        <MoneyField name="labour_gbp" label={data.materialsAllowed ? "Labour" : "Total price"} required defaultValue={pounds(last?.labour_pence)} />
        {data.materialsAllowed && <MoneyField name="materials_gbp" label="Materials (optional)" defaultValue={pounds(last?.materials_pence)} />}
        <SelectField name="duration_minutes" label="How long will it take?" defaultValue={String(usual)}>{lengths.map((m) => <option key={m} value={m}>{durationLabel(m)}</option>)}</SelectField>
      </div>
      <TextareaField name="note" label="What's included" maxLength={1000} defaultValue={last?.note ?? ""} placeholder="What the price covers and anything it doesn't" hint="Don't include your name, company or contact details. The customer sees who you are if they choose your quote." />
      <AvailabilityFields data={data} />
      <p className="small muted">SoConvenient keeps 10% commission from the amount the customer pays{data.materialsAllowed ? "" : "; materials can't be itemised separately yet, so include everything in one price"}.</p>
    </ActionForm>
  );
}

function OfferActions({ data, pending }: { data: BookingData; pending: Revision | null }) {
  const b = data.booking;
  const offer = data.myOffer!;
  const quoting = b.pricing_type === "quote";
  const sent = offer.status === "accepted"; // a quote has been sent; with none pending, the customer turned it down
  const decline = (label: string, confirm: string) => (
    <ActionButton action="booking.offer" body={{ offer_id: offer.id, accept: false }} className="btn btn-secondary" confirm={confirm} confirmLabel={label} success={sent ? "Quote withdrawn." : "Declined."}>{label}</ActionButton>
  );
  if (sent) {
    return (
      <Panel title="Your quote">
        <div className="stack">
          {pending ? <><RevisionCard rev={pending} respond={false} /><Notice tone="info" icon="clock">Waiting for the customer to decide. They may be comparing other quotes. Keep this time free, or withdraw your quote.</Notice></>
            : <Notice tone="warn">The customer declined your last quote. You can send a different price while their request is open.</Notice>}
          <div className="row">
            <DialogButton label={pending ? "Change your quote" : "Send a new quote"} title="New quote">{(close) => <QuoteForm data={data} last={data.revisions[0] ?? null} onDone={close} />}</DialogButton>
            {decline("Withdraw", "Withdraw from this request? The customer won't be able to choose your quote.")}
          </div>
        </div>
      </Panel>
    );
  }
  return (
    <Panel title={quoting ? "Quote request" : b.urgent ? "Emergency job offer" : "Job offer"}>
      <div className="stack">
        <Notice tone="info" icon="clock">Respond by {fmtShort(offer.expires_at)}. {quoting ? "Several providers may be quoting." : b.timing === "asap" ? "Other providers have been asked too, and the first to confirm gets the job." : "After that it goes to the next provider."}</Notice>
        {quoting ? <QuoteForm data={data} last={null} /> : (
          <ActionForm action="booking.offer" extra={{ offer_id: offer.id, accept: true }} submit="Confirm and take the job" success="The job is yours. The customer has been asked to pay.">
            <p className="soft">This commits you to the job at {gbp(b.unit_price_pence)}{b.pricing_type === "hourly" ? " per hour" : ""}, less 10% commission.</p>
            <AvailabilityFields data={data} />
          </ActionForm>
        )}
        <div className="row">{decline(quoting ? "Decline to quote" : "Decline", "Decline this request? It will be offered to another provider.")}</div>
      </div>
    </Panel>
  );
}

function ProviderActions({ data, pending }: { data: BookingData; pending: Revision | null }) {
  const b = data.booking;
  if (data.viewer === "offered" && data.myOffer) return <OfferActions data={data} pending={pending} />;
  const canChange = ["accepted", "confirmed", "en_route", "in_progress"].includes(b.status);
  const cancelNote = b.paid_pence > 0 ? "The customer will be refunded in full." : "The customer hasn't been charged.";
  return (
    <Panel title="Your next step">
      <div className="stack">
        {b.status === "accepted" && <Notice tone="warn" icon="clock">{b.paid_pence > 0 ? "Waiting for the customer to approve you for this job, which they've already paid for." : "Waiting for the customer to pay."} The job isn't confirmed until they do — please don't start work yet.</Notice>}
        {b.status === "confirmed" && <>
          <Notice tone="ok">Paid and confirmed for {fmtDateTime(b.start_at)}.</Notice>
          <div className="row">
            <ActionButton action="booking.progress" body={{ booking_id: b.id, to: "en_route" }} className="btn" success="Customer notified you're on the way.">I'm on my way</ActionButton>
            <ActionButton action="booking.progress" body={{ booking_id: b.id, to: "in_progress" }} className="btn btn-secondary" success="Work started.">Start work</ActionButton>
          </div>
        </>}
        {b.status === "en_route" && <div className="row"><ActionButton action="booking.progress" body={{ booking_id: b.id, to: "in_progress" }} className="btn" success="Work started.">I've arrived — start work</ActionButton></div>}
        {b.status === "in_progress" && (
          <ActionForm action="booking.progress" extra={{ booking_id: b.id, to: "completed" }} submit="Mark as completed" submitClass="btn" success="Marked as completed. The customer has been asked to confirm.">
            <TextareaField name="note" label="Completion note (optional)" maxLength={500} placeholder="Anything the customer should know" />
            <div className="field"><span className="label">Completion photos (optional)</span><Uploader name="evidence_keys" purpose="evidence" multiple label="Add photos of the finished work" /></div>
          </ActionForm>
        )}
        {canChange && pending && <><RevisionCard rev={pending} respond={false} /><Notice tone="info" icon="clock">Waiting for the customer to approve this price change.</Notice></>}
        {b.status === "completed" && (
          b.customer_confirmed_at
            ? <Notice tone="ok">The customer confirmed completion on {fmtShort(b.customer_confirmed_at)}.{b.transfer_status === "transferred" ? " Your payout has been sent to your Stripe account." : b.transfer_status === "blocked" ? (b.transfer_hold_reason ? ` Your payout is on hold: ${b.transfer_hold_reason}` : " Your payout is on hold — check the Earnings page for what's needed.") : ""}</Notice>
            : <Notice tone="info" icon="clock">Waiting for the customer to confirm completion. Your payout is released once they do.</Notice>
        )}
        {b.status === "disputed" && <Notice tone="warn">A problem was reported on this booking. SoConvenient is reviewing it and payouts are paused until it's resolved.</Notice>}
        {b.status === "cancelled" && <Notice>This booking was cancelled.</Notice>}
        {canChange && (
          <div className="row">
            {!pending && <DialogButton label="Request a price change" title="Request a price change">{(close) => <RevisionForm data={data} onDone={close} />}</DialogButton>}
            {["accepted", "confirmed"].includes(b.status) && <CancelButton id={b.id} label="Cancel job" note={cancelNote} />}
            {["confirmed", "en_route", "in_progress"].includes(b.status) && <ProblemButton id={b.id} />}
          </div>
        )}
        {b.status === "completed" && b.transfer_status !== "transferred" && <div className="row"><ProblemButton id={b.id} /></div>}
      </div>
    </Panel>
  );
}
