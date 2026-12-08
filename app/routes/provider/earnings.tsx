import { useEffect, useRef, useState } from "react";
import { Link, redirect, useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { providerEarnings } from "~/.server/bookings";
import { q, userCtx } from "~/.server/load";
import { getProviderWorkspace } from "~/.server/providers";
import { getSettings, stripeConfigured } from "~/.server/settings";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { ActionButton, Badge, Empty, Notice, PageHead, Panel, Stat, StatusBadge, toast, useAction } from "~/components/ui";
import { PAYMENT_STATUS, fmtDate, fmtShort, gbp } from "~/shared/format";
import { JOB_STATUS, type ProviderProfile } from "./shared";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  if (ctx.user.provider !== "approved") throw redirect("/provider");
  const [ws, earnings, settings] = await Promise.all([q(getProviderWorkspace(ctx)), q(providerEarnings(ctx)), getSettings(ctx.db)]);
  if (!ws) throw redirect("/provider");
  const p = ws.profile as unknown as ProviderProfile;
  return {
    totals: earnings.totals, items: earnings.items, payoutHold: earnings.payoutHold, tipsEnabled: settings.tips_enabled,
    stripe: { configured: stripeConfigured(ctx.env), started: Boolean(p.stripe_account_id), details: p.stripe_details_submitted === 1, transfers: p.stripe_transfers_enabled === 1, payouts: p.stripe_payouts_enabled === 1 },
  };
}

export const meta = () => pageTitle("Earnings");

type Data = ReturnType<typeof useLoaderData<typeof loader>>;

/**
 * Stripe sends the provider back with ?stripe=return (finished or left onboarding) or ?stripe=refresh (link expired).
 * Neither proves anything, so the account state is re-read from Stripe by the server before the page shows it.
 */
function useStripeReturn(): boolean {
  const [sp, setSp] = useSearchParams();
  const { run } = useAction();
  const done = useRef(false);
  const flag = sp.get("stripe");
  const [checking, setChecking] = useState(flag === "return");
  useEffect(() => {
    if (done.current || !flag) return;
    done.current = true;
    const clear = () => setSp((prev) => { prev.delete("stripe"); return prev; }, { replace: true, preventScrollReset: true });
    if (flag !== "return") {
      if (flag === "refresh") toast("That Stripe link expired. Continue onboarding to get a new one.");
      clear();
      return;
    }
    void (async () => {
      const res = await run("stripe.refresh", {}, { quiet: true });
      setChecking(false);
      if (!res) toast("We couldn't check your Stripe account just now. Use “Check status” to try again.", true);
      clear();
    })();
  }, [flag, run, setSp]);
  return checking;
}

/** Asks the server for a Stripe-hosted link and sends the browser there. Nothing changes here until Stripe reports back. */
function StripeLink({ action, className, children }: { action: "stripe.onboard" | "stripe.dashboard"; className: string; children: React.ReactNode }) {
  const { run, busy } = useAction();
  const [leaving, setLeaving] = useState(false);
  async function go() {
    const res = await run<{ url?: string }>(action, {}, { revalidate: false });
    if (res?.url) {
      setLeaving(true);
      window.location.assign(res.url);
    }
  }
  return <button type="button" className={className} disabled={busy || leaving} onClick={go}>{(busy || leaving) && <span className="spinner" />}{children}</button>;
}

export default function ProviderEarnings() {
  const d = useLoaderData<typeof loader>();
  const checking = useStripeReturn();
  const t = d.totals;
  const held = d.items.filter((i) => i.transfer_status === "blocked");
  const onHold = held.length;
  // Each held booking carries the reason recorded when it was held; the general explanation is only for any that don't.
  const reasonsShown = held.every((i) => i.hold_reason);
  return (
    <div className="stack stack-l">
      <PageHead title="Earnings" />
      {checking && <Notice tone="info">Checking your account with Stripe…</Notice>}
      {d.payoutHold && (
        <Notice tone="warn">
          <b>SoConvenient has put your payouts on hold{d.payoutHold.since != null ? ` since ${fmtDate(d.payoutHold.since)}` : ""}.</b>
          <div style={{ whiteSpace: "pre-wrap" }}>{d.payoutHold.reason}</div>
        </Notice>
      )}
      <StripePanel stripe={d.stripe} />

      {d.items.length === 0 ? (
        <Empty title="No earnings yet">Bookings appear here once a customer has paid. Your share is paid out after the work is completed and the customer confirms it.</Empty>
      ) : (
        <>
          <div className="stats">
            <Stat value={gbp(t.entitlement)} label="Your share" />
            <Stat value={gbp(t.transferred)} label="Paid out" />
            <Stat value={gbp(t.awaiting)} label="Not yet paid out" alert={onHold > 0} />
          </div>
          {onHold > 0 && (
            <Notice tone="warn">
              {onHold} payout{onHold === 1 ? " is" : "s are"} on hold.{" "}
              {reasonsShown
                ? `The reason is shown on ${onHold === 1 ? "the booking" : "each booking"} below.`
                : "A payout is held when the agreed total hasn't been paid in full, a card dispute is open, or your Stripe account can't receive transfers yet."}
              {" "}It's retried automatically once that's resolved.
            </Notice>
          )}
          <div className="split">
            <Panel title="Bookings" flush>
              <div className="rows">{d.items.map((i) => <EarningRow key={i.id} item={i} />)}</div>
            </Panel>
            <aside className="stack sticky">
              <Panel title="Summary">
                <div className="sums">
                  <div><span className="muted">Booking value paid, after refunds</span><span className="num">{gbp(t.gross)}</span></div>
                  <div><span className="muted">SoConvenient commission (10%)</span><span className="num">{gbp(-t.commission)}</span></div>
                  <div className="total"><span>Your share</span><span className="num">{gbp(t.entitlement)}</span></div>
                  {(d.tipsEnabled || t.tips > 0) && <div><span className="muted">Tips (yours in full)</span><span className="num">{gbp(t.tips)}</span></div>}
                  <div><span className="muted">Paid out to your Stripe account</span><span className="num">{gbp(t.transferred)}</span></div>
                  <div><span className="muted">Not yet paid out</span><span className="num">{gbp(t.awaiting)}</span></div>
                  {t.refunded > 0 && <div><span className="muted">Refunded to customers</span><span className="num">{gbp(t.refunded)}</span></div>}
                </div>
                <p className="small muted" style={{ marginTop: 14 }}>
                  “Not yet paid out” covers paid bookings still in progress, waiting for the customer to confirm, or on hold. Cancelled bookings are refunded and not counted.
                </p>
              </Panel>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}

function StripePanel({ stripe: s }: { stripe: Data["stripe"] }) {
  const yesNo = (v: boolean) => <Badge tone={v ? "green" : "plain"}>{v ? "Yes" : "No"}</Badge>;
  let state: React.ReactNode;
  if (!s.configured) {
    state = <Notice tone="warn">Payouts aren't available yet. SoConvenient hasn't connected its own Stripe account, so onboarding can't start and no money can be paid out. Nothing is needed from you for now.</Notice>;
  } else if (!s.started) {
    state = <p className="small soft">Your share of each booking is paid to a Stripe account in your name. Stripe collects your identity and bank details on its own pages.</p>;
  } else if (!s.details) {
    state = <Notice tone="warn">Stripe onboarding isn't finished. Until it is, your share of completed bookings can't be paid out.</Notice>;
  } else if (!s.transfers) {
    state = <Notice tone="warn">Stripe has your details but your account can't receive transfers yet. Stripe may still be checking them or need something more from you.</Notice>;
  } else if (!s.payouts) {
    state = <Notice tone="warn">Your Stripe account can receive your share, but Stripe has payouts to your bank switched off. Open your Stripe dashboard to see what it needs.</Notice>;
  } else {
    state = <Notice tone="ok">Your Stripe account is connected and can receive payouts.</Notice>;
  }
  return (
    <Panel title="Payouts with Stripe">
      <div className="stack">
        {state}
        {s.started && (
          <dl className="dl">
            <dt>Details submitted</dt><dd>{yesNo(s.details)}</dd>
            <dt>Can receive transfers</dt><dd>{yesNo(s.transfers)}</dd>
            <dt>Bank payouts enabled</dt><dd>{yesNo(s.payouts)}</dd>
          </dl>
        )}
        {s.started && <p className="small muted">As last reported to SoConvenient by Stripe.</p>}
        {s.configured && (
          <div className="row">
            {!(s.details && s.transfers) && (
              <StripeLink action="stripe.onboard" className="btn"><Icon name="external" size={18} />{s.started ? "Continue Stripe onboarding" : "Set up payouts with Stripe"}</StripeLink>
            )}
            {s.details && <StripeLink action="stripe.dashboard" className="btn btn-secondary"><Icon name="external" size={18} />Open Stripe dashboard</StripeLink>}
            {s.started && <ActionButton action="stripe.refresh" className="btn btn-ghost" success="Status updated from Stripe."><Icon name="refresh" size={18} />Check status</ActionButton>}
          </div>
        )}
      </div>
    </Panel>
  );
}

function payoutState(i: Data["items"][number]): { tone: "green" | "yellow" | "red" | "plain"; text: string } {
  if (i.transfer_status === "reversed") return { tone: "red", text: "Payout reversed" };
  if (i.transferred > 0) return { tone: "green", text: `Paid out ${gbp(i.transferred)}${i.transfer_at ? ` · ${fmtShort(i.transfer_at)}` : ""}` };
  if (i.status === "cancelled") return { tone: "plain", text: "No payout — cancelled" };
  if (i.transfer_status === "blocked") return { tone: "yellow", text: "Payout on hold" };
  if (i.status === "disputed") return { tone: "yellow", text: "Paused while under review" };
  if (i.status !== "completed") return { tone: "plain", text: "Released once completion is confirmed" };
  if (!i.customer_confirmed_at) return { tone: "yellow", text: "Waiting for customer to confirm" };
  return { tone: "plain", text: "Not paid out yet" };
}

function EarningRow({ item: i }: { item: Data["items"][number] }) {
  const payout = payoutState(i);
  return (
    <Link className="rowlink" to={`/provider/jobs/${i.id}`}>
      <div className="stack stack-s grow">
        <div className="row row-s between">
          <span className="strong">{i.title ?? "Service booking"}</span>
          <span className="strong num">{gbp(i.entitlement + i.tip)}</span>
        </div>
        <span className="small muted num">
          {i.ref} · {fmtDate(i.start_at)} · Paid {gbp(i.gross)} − commission {gbp(i.commission)}{i.tip > 0 ? ` + tip ${gbp(i.tip)}` : ""}{i.refunded > 0 ? ` · refunded ${gbp(i.refunded)}` : ""}
        </span>
        <div className="row row-s">
          <StatusBadge status={i.status} labels={JOB_STATUS} />
          <StatusBadge status={i.payment_status} labels={PAYMENT_STATUS} />
          <Badge tone={payout.tone}>{payout.text}</Badge>
        </div>
        {i.hold_reason && <span className="small soft">On hold: {i.hold_reason}</span>}
        {i.transfer_error && <span className="form-error">The last transfer attempt failed: {i.transfer_error}</span>}
      </div>
      <Icon name="chevron-right" size={18} className="chev" />
    </Link>
  );
}
