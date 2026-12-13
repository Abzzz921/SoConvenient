// Pieces shared by the booking and order views: payment return handling, addresses, live location.
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { ago, fmtShort, gbp } from "~/shared/format";
import { Icon } from "./icons";
import { Notice, Panel, StatusBadge, api, toast, useAction } from "./ui";

export const EVENT_LABELS: Record<string, string> = {
  requested: "Request sent", provider_assigned: "Provider confirmed", staff_offered: "Our team asked a provider", offer_declined: "A provider declined", offer_expired: "A provider didn't respond in time",
  replacement_proposed: "New provider proposed", replacement_approved: "New provider approved", replacement_declined: "Asked for a different provider",
  quote_sent: "Quote received", quote_accepted: "Quote accepted", quote_declined: "Quote declined", change_requested: "Price change requested", change_approved: "Price change approved", change_declined: "Price change declined",
  paid: "Payment received", payment_received: "Payment received", en_route: "On the way", in_progress: "Work started", completed: "Marked as completed", completion_confirmed: "Completion confirmed",
  cancelled: "Cancelled", disputed: "Problem reported", rematch_requested: "Asked more providers", unassigned: "Passed to our team",
  provider_released: "Provider changed by SoConvenient", confirmed_with_replacement: "Confirmed with the new provider", switched_to_quotes: "Changed to a quotation request", staff_quote: "Quote recorded by staff",
  placed: "Order placed", assigned: "Shopper assigned", shopping: "Shopping started", item_unavailable: "Item unavailable", substitution_proposed: "Replacement suggested", price_change_proposed: "Higher shelf price found",
  substitution_approved: "Replacement approved", price_change_approved: "Price change approved", substitution_rejected: "Replacement declined", substitution_expired: "No reply — item removed",
  purchased: "Items purchased", delivered: "Delivered", refund: "Refund issued", refunded: "Refund issued",
};

/**
 * After Stripe Checkout returns here, ask the server to reconcile the payment with Stripe.
 * The page only ever shows what the server recorded; the query string by itself changes nothing.
 */
export function usePaymentReturn() {
  const [sp, setSp] = useSearchParams();
  const { run } = useAction();
  const done = useRef(false);
  const paymentId = sp.get("payment");
  const cancelled = sp.get("payment_cancelled");
  const [checking, setChecking] = useState(Boolean(paymentId));
  useEffect(() => {
    if (done.current || (!paymentId && !cancelled)) return;
    done.current = true;
    const clear = () => setSp((prev) => { prev.delete("payment"); prev.delete("payment_cancelled"); return prev; }, { replace: true, preventScrollReset: true });
    if (cancelled) {
      toast("Payment cancelled — nothing was charged.");
      clear();
      return;
    }
    void (async () => {
      const res = await run<{ status: string }>("payment.sync", { payment_id: paymentId }, { quiet: true });
      setChecking(false);
      if (res?.status === "paid") toast("Payment received. Thank you.");
      else if (res) toast("We haven't received confirmation of that payment yet. This page will update when we do.");
      else toast("We couldn't check that payment just now. It will update automatically once confirmed.", true);
      clear();
    })();
  }, [paymentId, cancelled, run, setSp]);
  return checking;
}

/** Ask the server for a Stripe Checkout session and send the browser there. `redirected` is false when no payment was needed. */
export async function startCheckout(action: string, body: Record<string, unknown>): Promise<{ error: string | null; redirected: boolean }> {
  const res = await api<{ url?: string | null }>(action, body);
  if (!res.ok) return { error: res.error.message, redirected: false };
  if (res.data.url) {
    window.location.assign(res.data.url);
    return { error: null, redirected: true };
  }
  return { error: null, redirected: false };
}

export interface JobAddress { line1: string; line2: string | null; city: string; postcode: string; notes: string | null }
export const addressLine = (a: JobAddress) => [a.line1, a.line2, a.city, a.postcode].filter(Boolean).join(", ");
/** Hand off to the device's own maps app for turn-by-turn directions. No map tiles or paid routing calls are made by us. */
export const directionsUrl = (destination: string) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`;

export function AddressBlock({ address, directions }: { address: JobAddress; directions?: boolean }) {
  return (
    <div className="stack stack-s">
      <div>{address.line1}{address.line2 ? `, ${address.line2}` : ""}<br />{address.city} {address.postcode}</div>
      {address.notes && <div className="small muted">Access notes: {address.notes}</div>}
      {directions && <a className="link small" href={directionsUrl(addressLine(address))} target="_blank" rel="noreferrer">Open directions in Maps</a>}
    </div>
  );
}

export interface SharedLocation { lat: number; lng: number; accuracy: number | null; recorded_at: number }
const STALE_MS = 3 * 60_000;

/** What the customer (or staff) sees: the last position actually shared, with its age and accuracy, or an honest absence. */
export function LocationCard({ location, now, expected, who }: { location: SharedLocation | null; now: number; expected: boolean; who: string }) {
  if (!expected && !location) return null;
  const stale = location ? now - location.recorded_at > STALE_MS : false;
  return (
    <Panel title="Live location">
      {location ? (
        <div className="stack stack-s">
          <div className="row row-s"><StatusBadge status={stale ? "pending" : "active"} labels={{ pending: "Not updating", active: "Sharing now" }} /></div>
          <p className="small soft">Last shared {ago(location.recorded_at, now)} ({fmtShort(location.recorded_at)}){location.accuracy != null ? `, accurate to about ${Math.round(location.accuracy)} m` : ""}.</p>
          {stale && <p className="small muted">The position hasn't updated for a while, so it may be out of date.</p>}
          <div><a className="btn btn-secondary btn-s" href={`https://www.google.com/maps?q=${location.lat},${location.lng}`} target="_blank" rel="noreferrer"><Icon name="pin" size={16} />View on a map</a></div>
        </div>
      ) : (
        <p className="small muted">{who} isn't sharing a location at the moment. Location sharing is optional.</p>
      )}
    </Panel>
  );
}

/**
 * The worker's own control. Sharing is opt-in, uses the browser's geolocation permission, runs only while this
 * page is open, and can be stopped at any time — which also deletes the stored position.
 */
export function LocationSharer(props: { type: "booking" | "order"; id: string; active: boolean }) {
  // Unmounting when the job is no longer active clears the geolocation watch and resets the control.
  return props.active ? <ActiveSharer type={props.type} id={props.id} /> : null;
}

function ActiveSharer({ type, id }: { type: "booking" | "order"; id: string }) {
  const [state, setState] = useState<"off" | "on" | "denied" | "unavailable">("off");
  const [last, setLast] = useState<{ at: number; accuracy: number | null } | null>(null);
  const watch = useRef<number | null>(null);
  const sentAt = useRef(0);
  const stop = async (notify = true) => {
    if (watch.current != null) navigator.geolocation.clearWatch(watch.current);
    watch.current = null;
    setState("off");
    if (notify) await api("location.stop", { type, id });
  };
  useEffect(() => () => { if (watch.current != null) navigator.geolocation.clearWatch(watch.current); }, []);
  function start() {
    if (!("geolocation" in navigator)) return setState("unavailable");
    setState("on");
    watch.current = navigator.geolocation.watchPosition(
      (pos) => {
        if (Date.now() - sentAt.current < 15_000) return;
        sentAt.current = Date.now();
        void api("location.update", { type, id, lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null }).then((res) => {
          if (res.ok) setLast({ at: Date.now(), accuracy: pos.coords.accuracy });
          else void stop(false);
        });
      },
      (err) => {
        if (watch.current != null) navigator.geolocation.clearWatch(watch.current);
        watch.current = null;
        setState(err.code === err.PERMISSION_DENIED ? "denied" : "unavailable");
      },
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 30_000 },
    );
  }
  return (
    <Panel title="Share your location">
      <div className="stack stack-s">
        {state === "on" ? (
          <>
            <Notice tone="ok" icon="navigation">{last ? `Sharing. Last sent at ${new Date(last.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}${last.accuracy != null ? `, accurate to about ${Math.round(last.accuracy)} m` : ""}.` : "Waiting for your device to report a position…"}</Notice>
            <p className="small muted">Sharing continues only while this page stays open.</p>
            <div><button type="button" className="btn btn-secondary btn-s" onClick={() => void stop()}>Stop sharing</button></div>
          </>
        ) : (
          <>
            <p className="small muted">Optional. The customer sees your last position, when it was sent and its accuracy, for this job only and until it ends.</p>
            {state === "denied" && <Notice tone="warn">Location permission was refused. Allow location for this site in your browser settings to share.</Notice>}
            {state === "unavailable" && <Notice tone="warn">Your device couldn't provide a location. You can carry on without sharing.</Notice>}
            <div><button type="button" className="btn btn-secondary btn-s" onClick={start}><Icon name="navigation" size={16} />Share my location</button></div>
          </>
        )}
      </div>
    </Panel>
  );
}

export interface PaymentLine { id: string; kind: string; amount_pence: number; tip_pence?: number; status: string; refunded_pence: number; created_at: number; paid_at: number | null }
const PAYMENT_KINDS: Record<string, string> = { booking: "Booking payment", booking_adjustment: "Additional payment", order: "Order payment", order_adjustment: "Price difference" };
export function PaymentsPanel({ payments }: { payments: PaymentLine[] }) {
  if (!payments.length) return null;
  return (
    <Panel title="Payments" flush>
      <div className="rows">
        {payments.map((p) => (
          <div key={p.id} className="row between nowrap-row" style={{ padding: "12px 18px" }}>
            <div className="grow">
              <div className="strong small">{PAYMENT_KINDS[p.kind] ?? "Payment"}</div>
              <div className="tiny muted">{fmtShort(p.paid_at ?? p.created_at)}{p.refunded_pence ? ` · ${gbp(p.refunded_pence)} refunded` : ""}{p.tip_pence ? ` · includes ${gbp(p.tip_pence)} tip` : ""}</div>
            </div>
            <div className="right nowrap"><div className="num strong">{gbp(p.amount_pence + (p.tip_pence ?? 0))}</div><StatusBadge status={p.status} /></div>
          </div>
        ))}
      </div>
    </Panel>
  );
}
