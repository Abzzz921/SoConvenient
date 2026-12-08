// The booking page, shared by the customer, the assigned (or offered) provider and staff.
// It renders exactly what the server returned for this viewer; every button calls a real action.
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import type { getBooking } from "~/.server/bookings";
import { BOOKING_STATUS, PAYMENT_STATUS, durationLabel, fileUrl, fmtDateTime, fmtShort, fmtTime, gbp } from "~/shared/format";
import { Icon, Stars } from "./icons";
import { AddressBlock, EVENT_LABELS, LocationCard, LocationSharer, PaymentsPanel, startCheckout, usePaymentReturn } from "./job";
import { ActionButton, ActionForm, Badge, DialogButton, FileLinks, MoneyField, Notice, PageHead, Panel, StatusBadge, TextareaField, Thread, Timeline, Uploader, useLiveRefresh, type ThreadData } from "./ui";

export type BookingData = Awaited<ReturnType<typeof getBooking>>;

const STAGES = ["Requested", "Accepted", "Confirmed", "On the way", "In progress", "Completed"];
const STAGE_OF: Record<string, number> = { matching: 0, unassigned: 0, quote_requested: 0, quoted: 0, accepted: 1, confirmed: 2, en_route: 3, in_progress: 4, completed: 6 };
const LIVE = new Set(["matching", "quote_requested", "quoted", "accepted", "confirmed", "en_route", "in_progress"]);

export function BookingView({ data, thread, back, children }: { data: BookingData; thread: ThreadData | null; back: string; children?: ReactNode }) {
  const { booking: b, viewer } = data;
  const checking = usePaymentReturn();
  useLiveRefresh(15_000, LIVE.has(b.status));
  const stage = STAGE_OF[b.status];
  const pending = data.revisions.find((r) => r.status === "proposed") ?? null;
  const requestPhotos = data.photos.filter((p) => p.purpose === "booking_photo").map((p) => p.key);
  const evidence = data.photos.filter((p) => p.purpose === "evidence").map((p) => p.key);
  const when = b.timing === "asap" && ["matching", "unassigned", "quote_requested", "quoted", "accepted"].includes(b.status)
    ? "As soon as possible"
    : `${fmtDateTime(b.start_at)} – ${fmtTime(b.end_at)}`;
  return (
    <div className="stack stack-l">
      <PageHead back={back} backLabel={viewer === "customer" ? "Your bookings" : viewer === "staff" ? "All bookings" : "Your jobs"} title={data.listing?.title ?? data.category} sub={`Booking ${b.ref}${b.urgent ? " · Urgent" : ""}`}
        actions={<StatusBadge status={b.status} labels={BOOKING_STATUS} />} />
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
          <Panel title="Details">
            <dl className="dl">
              <dt>Service</dt><dd>{data.category}{data.listing ? ` · ${data.listing.title}` : ""}</dd>
              <dt>When</dt><dd>{when}{b.timing === "asap" ? <span className="muted"> · requested ASAP</span> : null}</dd>
              <dt>Length</dt><dd>{b.pricing_type === "hourly" && b.hours_x2 ? durationLabel(b.hours_x2 * 30) : data.listing ? `About ${durationLabel(data.listing.duration_minutes)}` : "To be agreed"}</dd>
              <dt>Where</dt><dd>{b.address ? <AddressBlock address={b.address} directions={viewer === "provider" && ["confirmed", "en_route", "in_progress"].includes(b.status)} /> : <>{b.area} <span className="muted small">— full address shared once you accept</span></>}</dd>
              <dt>Request</dt><dd style={{ whiteSpace: "pre-wrap" }}>{b.description}</dd>
              {b.cancel_reason && <><dt>Cancelled</dt><dd>{b.cancel_reason}</dd></>}
            </dl>
            {requestPhotos.length > 0 && <div style={{ marginTop: 16 }}><div className="label" style={{ marginBottom: 8 }}>Customer photos</div><FileLinks keys={requestPhotos} /></div>}
            {evidence.length > 0 && <div style={{ marginTop: 16 }}><div className="label" style={{ marginBottom: 8 }}>Completion photos</div><FileLinks keys={evidence} /></div>}
          </Panel>
          {thread && viewer !== "offered" && (
            <Panel title="Messages"><Thread type="booking" id={b.id} thread={thread} now={data.now} closedNote="Messaging opens once a provider is assigned." /></Panel>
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
          : b.total_pence == null && <div><span className="muted">{basis}</span><span>{b.pricing_type === "quote" ? "To be quoted" : "Set when a provider accepts"}</span></div>}
        {changed !== 0 && <div><span className="muted">{changed > 0 ? "Approved price change" : "Price reduction"}</span><span className="num">{changed > 0 ? "+" : "−"}{gbp(Math.abs(changed))}</span></div>}
        {b.max_price_pence != null && <div><span className="muted">Your limit{b.pricing_type === "hourly" ? " (per hour)" : ""}</span><span className="num">{gbp(b.max_price_pence)}</span></div>}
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
      {viewer === "customer" && b.total_pence == null && <p className="small muted" style={{ marginTop: 12 }}>Nothing is charged until a provider accepts and you choose to pay.</p>}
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
        <Link to={`/pro/${provider.id}`} className="row nowrap-row" style={{ textDecoration: "none" }}>
          <span className="avatar">{provider.avatar_key ? <img src={fileUrl(provider.avatar_key)} alt="" /> : provider.display_name.charAt(0).toUpperCase()}</span>
          <span className="grow"><b>{provider.display_name}</b><br /><span className="small muted">View profile</span></span>
        </Link>
        {provider.phone && <p className="small" style={{ marginTop: 12 }}><a className="link" href={`tel:${provider.phone.replace(/\s/g, "")}`}>{provider.phone}</a></p>}
      </Panel>
    );
  }
  return (
    <Panel title={viewer === "staff" ? "People" : "Customer"}>
      <dl className="dl">
        <dt>Customer</dt><dd>{customer?.name}{customer?.business_name ? ` · ${customer.business_name}` : ""}</dd>
        {customer?.phone && <><dt>Phone</dt><dd><a className="link" href={`tel:${customer.phone.replace(/\s/g, "")}`}>{customer.phone}</a></dd></>}
        {viewer === "staff" && <><dt>Provider</dt><dd>{provider ? <Link className="link" to={`/admin/applications/provider/${provider.id}`}>{provider.display_name}</Link> : "Not assigned"}{provider?.phone ? ` · ${provider.phone}` : ""}</dd></>}
      </dl>
    </Panel>
  );
}

type Revision = BookingData["revisions"][number];

function RevisionCard({ rev, respond }: { rev: Revision; respond: boolean }) {
  const total = rev.labour_pence + rev.materials_pence;
  return (
    <div className="stack">
      <div className="row between"><b>{rev.kind === "quote" ? "Quote" : "Proposed new price"}</b><span className="muted small">{fmtShort(rev.created_at)}</span></div>
      <div className="sums">
        {rev.materials_pence > 0 && <><div><span className="muted">Labour</span><span className="num">{gbp(rev.labour_pence)}</span></div><div><span className="muted">Materials</span><span className="num">{gbp(rev.materials_pence)}</span></div></>}
        <div className="total"><span>Total</span><span className="num">{gbp(total)}</span></div>
      </div>
      {rev.note && <p className="soft small" style={{ whiteSpace: "pre-wrap" }}>{rev.note}</p>}
      {respond && (
        <div className="row">
          <ActionButton action="booking.revision.respond" body={{ revision_id: rev.id, accept: true }} className="btn" success={rev.kind === "quote" ? "Quote accepted." : "New price approved."}>{rev.kind === "quote" ? "Accept quote" : "Approve new price"}</ActionButton>
          <ActionButton action="booking.revision.respond" body={{ revision_id: rev.id, accept: false }} className="btn btn-secondary" confirm={rev.kind === "quote" ? "Decline this quote? The provider can send a revised one." : "Decline this change? The agreed price stays as it is."} confirmLabel="Decline">Decline</ActionButton>
        </div>
      )}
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
          <Notice tone="info" icon="clock">{b.mode === "manual" ? "We've asked your chosen provider to accept." : "We're offering your request to eligible providers, best match first."} You'll be notified as soon as someone accepts. Nothing is charged until then.</Notice>
          <div className="row"><CancelButton id={b.id} note={cancelNote} /></div>
        </>}
        {b.status === "unassigned" && <>
          <Notice tone="warn">No provider accepted this request. You haven't been charged.</Notice>
          <ActionForm action="booking.rematch" extra={{ booking_id: b.id }} submit="Look for another provider" success="Looking for another provider.">
            {b.pricing_type !== "quote" && <MoneyField name="max_price_gbp" label={rate ? "Highest hourly rate you agree to pay" : "Highest price you agree to pay"} hint="We'll only match providers at or below this." defaultValue={b.max_price_pence != null ? (b.max_price_pence / 100).toFixed(2) : ""} required />}
          </ActionForm>
          <div className="row"><CancelButton id={b.id} note={cancelNote} /><Link className="link" to="/request">Send a custom request instead</Link></div>
        </>}
        {b.status === "quote_requested" && <>
          <Notice tone="info" icon="clock">{data.provider?.display_name ?? "Your provider"} has accepted and will send a quote. You decide whether to go ahead once you've seen the price.</Notice>
          <div className="row"><CancelButton id={b.id} note={cancelNote} /></div>
        </>}
        {pending && <RevisionCard rev={pending} respond />}
        {b.status === "quoted" && !pending && <Notice tone="info">Waiting for a revised quote.</Notice>}
        {b.status === "quoted" && <div className="row"><CancelButton id={b.id} note={cancelNote} /></div>}
        {b.status === "accepted" && <>
          <p className="soft">{data.provider?.display_name ?? "Your provider"} has accepted. The booking isn't confirmed until payment succeeds.</p>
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

function RevisionForm({ data, kind, onDone }: { data: BookingData; kind: "quote" | "change"; onDone?: () => void }) {
  const b = data.booking;
  return (
    <ActionForm action="booking.revision.propose" extra={{ booking_id: b.id }} submit={kind === "quote" ? "Send quote" : "Request price change"} success={kind === "quote" ? "Quote sent to the customer." : "Sent to the customer for approval."} onDone={onDone}>
      <div className="fields-2">
        <MoneyField name="labour_gbp" label={data.materialsAllowed ? "Labour" : "Total price"} required defaultValue={kind === "change" && b.labour_pence != null ? (b.labour_pence / 100).toFixed(2) : ""} />
        {data.materialsAllowed && <MoneyField name="materials_gbp" label="Materials (optional)" defaultValue={kind === "change" && b.materials_pence ? (b.materials_pence / 100).toFixed(2) : ""} />}
      </div>
      <TextareaField name="note" label="Note to the customer" maxLength={1000} placeholder={kind === "quote" ? "What's included in this price" : "Why the price needs to change"} />
      <p className="small muted">SoConvenient keeps 10% commission from the amount the customer pays{data.materialsAllowed ? "" : "; materials can't be itemised separately yet, so include everything in one price"}. The customer must approve before anything changes.</p>
    </ActionForm>
  );
}

function ProviderActions({ data, pending }: { data: BookingData; pending: Revision | null }) {
  const b = data.booking;
  if (data.viewer === "offered" && data.myOffer) {
    return (
      <Panel title="Job offer">
        <div className="stack">
          <Notice tone="info" icon="clock">Respond by {fmtTime(data.myOffer.expires_at)} — after that the offer moves to the next provider.</Notice>
          <p className="soft">{b.pricing_type === "quote" ? "The customer has asked for a quote. Accepting lets you see the full address and send your price." : `Accepting commits you to this job at ${gbp(b.unit_price_pence)}${b.pricing_type === "hourly" ? " per hour" : ""}, less 10% commission.`}</p>
          <div className="row">
            <ActionButton action="booking.offer" body={{ offer_id: data.myOffer.id, accept: true }} className="btn" success="Job accepted.">Accept job</ActionButton>
            <ActionButton action="booking.offer" body={{ offer_id: data.myOffer.id, accept: false }} className="btn btn-secondary" confirm="Decline this job? It will be offered to another provider." confirmLabel="Decline">Decline</ActionButton>
          </div>
        </div>
      </Panel>
    );
  }
  const canChange = ["accepted", "confirmed", "en_route", "in_progress"].includes(b.status);
  const cancelNote = b.paid_pence > 0 ? "The customer will be refunded in full." : "The customer hasn't been charged.";
  return (
    <Panel title="Your next step">
      <div className="stack">
        {b.status === "quote_requested" && <><p className="soft">Send the customer a price for this job. They'll accept or decline before anything is charged.</p><RevisionForm data={data} kind="quote" /></>}
        {b.status === "quoted" && <>{pending && <RevisionCard rev={pending} respond={false} />}<Notice tone="info" icon="clock">Waiting for the customer to respond to your quote.</Notice>
          <DialogButton label="Send a revised quote" title="Revised quote">{(close) => <RevisionForm data={data} kind="quote" onDone={close} />}</DialogButton></>}
        {b.status === "accepted" && <Notice tone="warn" icon="clock">Waiting for the customer to pay. The job isn't confirmed until they do — please don't start work yet.</Notice>}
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
        {(canChange || ["quote_requested", "quoted"].includes(b.status)) && (
          <div className="row">
            {canChange && !pending && <DialogButton label="Request a price change" title="Request a price change">{(close) => <RevisionForm data={data} kind="change" onDone={close} />}</DialogButton>}
            {["quote_requested", "quoted", "accepted", "confirmed"].includes(b.status) && <CancelButton id={b.id} label="Cancel job" note={cancelNote} />}
            {["confirmed", "en_route", "in_progress"].includes(b.status) && <ProblemButton id={b.id} />}
          </div>
        )}
        {b.status === "completed" && b.transfer_status !== "transferred" && <div className="row"><ProblemButton id={b.id} /></div>}
      </div>
    </Panel>
  );
}
