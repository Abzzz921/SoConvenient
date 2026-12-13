import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { overview } from "~/.server/admin";
import { can } from "~/.server/core";
import { q, staffCtx } from "~/.server/load";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { Badge, Blockers, Money, PageHead, Panel, Stat, StatusBadge } from "~/components/ui";
import { BOOKING_STATUS, ORDER_STATUS, fmtShort } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "staff");
  const o = await q(overview(ctx));
  const finance = can(ctx.user, "finance");
  return {
    counts: o.counts,
    bookings: o.bookings,
    queue: can(ctx.user, "bookings.view") ? o.queue : [],
    orders: o.orders,
    // Money totals are only sent to staff who may open the finance section.
    money: finance ? o.money : null,
    config: o.config,
    caps: {
      applications: can(ctx.user, "applications"),
      bookings: can(ctx.user, "bookings.view"),
      orders: can(ctx.user, "orders.view"),
      support: can(ctx.user, "support"),
      requests: can(ctx.user, "requests"),
      reviews: can(ctx.user, "reviews"),
      users: can(ctx.user, "users.view"),
      catalogue: can(ctx.user, "catalogue"),
      settings: can(ctx.user, "settings"),
      finance,
    },
  };
}

export const meta = () => pageTitle("Administration");

interface Tile { n: number; label: string; to: string; allowed: boolean; quiet?: boolean }

function Tiles({ title, tiles }: { title: string; tiles: Tile[] }) {
  return (
    <section className="stack stack-s" aria-label={title}>
      <h2 className="label">{title}</h2>
      <div className="stats">
        {tiles.map((t) => <Stat key={t.label} value={t.n} label={t.label} to={t.allowed ? t.to : undefined} alert={!t.quiet && t.n > 0} />)}
      </div>
    </section>
  );
}

function StatusCounts({ title, rows, labels, base, allowed, emptyTitle }: { title: string; rows: { status: string; n: number }[]; labels: Record<string, string>; base: string; allowed: boolean; emptyTitle: string }) {
  const order = Object.keys(labels);
  const sorted = [...rows].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
  return (
    <Panel title={title} flush={sorted.length > 0} actions={allowed ? <Link className="btn btn-ghost btn-s" to={base}>View all</Link> : undefined}>
      {sorted.length === 0 ? <p className="muted small">{emptyTitle}</p> : (
        <div className="rows">
          {sorted.map((r) => {
            const inner = <><StatusBadge status={r.status} labels={labels} /><span className="num strong" style={{ marginLeft: "auto" }}>{r.n}</span></>;
            return allowed
              ? <Link key={r.status} className="rowlink" to={`${base}?status=${r.status}`}>{inner}<Icon name="chevron-right" size={18} className="muted" /></Link>
              : <div key={r.status} className="row" style={{ padding: "13px 18px" }}>{inner}</div>;
          })}
        </div>
      )}
    </Panel>
  );
}

/** A plain count with a link to the list it counts, where this staff member may open it. */
function Total({ n, label, to }: { n: number; label: string; to: string | null }) {
  const inner = <><span>{label}</span><span className="num strong" style={{ marginLeft: "auto" }}>{n}</span></>;
  return to
    ? <Link className="rowlink" to={to}>{inner}<Icon name="chevron-right" size={18} className="muted" /></Link>
    : <div className="row" style={{ padding: "13px 18px" }}>{inner}</div>;
}

function Ready({ label, ok, blockers }: { label: string; ok: boolean; blockers: string[] }) {
  return (
    <div className="stack stack-s">
      <div className="row between"><span className="strong">{label}</span><Badge tone={ok ? "green" : "yellow"}>{ok ? "Open" : "Closed"}</Badge></div>
      {!ok && <Blockers items={blockers} />}
    </div>
  );
}

export default function AdminOverview() {
  const { counts: c, bookings, orders, queue, money, config, caps } = useLoaderData<typeof loader>();
  const waiting = c.bookings_unassigned + c.bookings_disputed + c.transfers_blocked + c.orders_unassigned + c.orders_awaiting_sub + c.providers_pending + c.categories_pending
    + c.drivers_pending + c.documents_pending + c.approvals_expiring + c.cases_open + c.requests_new + c.reviews_reported + c.refunds_failed + c.payment_alerts + c.cancelled_unrefunded;
  return (
    <div className="stack stack-l">
      <PageHead title="Overview" sub={waiting === 0 ? "Nothing is waiting for action." : "Counts in amber are waiting for action."} />

      <Tiles title="Service requests" tiles={[
        { n: c.bookings_unassigned, label: "Waiting to be allocated by our team", to: "/admin/bookings?status=unassigned", allowed: caps.bookings },
        { n: c.bookings_matching, label: "Being offered to providers", to: "/admin/bookings?status=matching", allowed: caps.bookings, quiet: true },
        { n: c.quotes_awaited, label: "Waiting for quotes", to: "/admin/bookings?status=quote_requested", allowed: caps.bookings, quiet: true },
        { n: c.quotes_to_compare, label: "Quotes with the customer to compare", to: "/admin/bookings?status=quoted", allowed: caps.bookings, quiet: true },
      ]} />

      {caps.bookings && (
        <Panel title="Needs manual intervention" flush={queue.length > 0} actions={<Link className="btn btn-ghost btn-s" to="/admin/bookings?status=exceptions">All exceptions</Link>}>
          {queue.length === 0 ? <p className="muted small">Nothing is waiting for our team: no request without a provider, open emergency, reported problem or replacement awaiting the customer.</p> : (
            <div className="rows">
              {queue.map((b) => (
                <Link key={b.id} className="rowlink" to={`/admin/bookings/${b.id}`}>
                  <div className="stack stack-s grow">
                    <div className="row row-s"><span className="strong">{b.category}</span>{b.urgent === 1 && <Badge tone="orange">Emergency</Badge>}{b.approval === 1 && <Badge tone="yellow">Customer to approve new provider</Badge>}</div>
                    <span className="small muted">{b.ref} · {b.area} · {b.timing === "asap" ? "as soon as possible" : fmtShort(b.start_at)} · requested {fmtShort(b.created_at)}</span>
                  </div>
                  <StatusBadge status={b.status} labels={BOOKING_STATUS} />
                  <Icon name="chevron-right" size={18} className="muted" />
                </Link>
              ))}
            </div>
          )}
        </Panel>
      )}

      <Tiles title="Service bookings" tiles={[
        { n: c.bookings_payment_due, label: "Provider confirmed, payment due", to: "/admin/bookings?status=accepted", allowed: caps.bookings, quiet: true },
        { n: c.bookings_confirmed, label: "Confirmed and upcoming", to: "/admin/bookings?status=confirmed", allowed: caps.bookings, quiet: true },
        { n: c.bookings_live, label: "On the way or in progress", to: "/admin/bookings?status=upcoming", allowed: caps.bookings, quiet: true },
        { n: c.bookings_disputed, label: "Under review after a reported problem", to: "/admin/bookings?status=disputed", allowed: caps.bookings },
        { n: c.transfers_blocked, label: "Provider transfers on hold", to: caps.finance ? "/admin/finance?view=exceptions" : "/admin/bookings?status=exceptions", allowed: caps.finance || caps.bookings },
        { n: c.awaiting_confirmation, label: "Completed, not yet confirmed by customer", to: "/admin/bookings?status=completed", allowed: caps.bookings, quiet: true },
      ]} />

      <Tiles title="Shopping orders" tiles={[
        { n: c.orders_unassigned, label: "Placed, no shopper", to: "/admin/orders?status=unassigned", allowed: caps.orders },
        { n: c.orders_awaiting_sub, label: "Waiting on a substitution decision", to: "/admin/orders?status=awaiting_substitution", allowed: caps.orders },
      ]} />

      <Tiles title="Applications and eligibility" tiles={[
        { n: c.providers_pending, label: "Provider applications", to: "/admin/applications?kind=provider&status=pending", allowed: caps.applications },
        { n: c.drivers_pending, label: "Shopper and driver applications", to: "/admin/applications?kind=driver&status=pending", allowed: caps.applications },
        { n: c.categories_pending, label: "Category requests", to: "/admin/applications?kind=provider&status=approved", allowed: caps.applications },
        { n: c.documents_pending, label: "Documents to review", to: "/admin/applications?kind=provider", allowed: caps.applications },
        { n: c.approvals_expiring, label: "Approvals expired or expiring in 30 days", to: "/admin/applications?kind=provider&status=approved", allowed: caps.applications },
      ]} />

      <Tiles title="Support and moderation" tiles={[
        { n: c.cases_open, label: "Unresolved support cases", to: "/admin/support", allowed: caps.support },
        { n: c.requests_new, label: "New custom requests", to: "/admin/requests?status=new", allowed: caps.requests },
        { n: c.reviews_reported, label: "Reported reviews", to: "/admin/reviews?filter=reported", allowed: caps.reviews },
      ]} />

      <Tiles title="Payment exceptions" tiles={[
        { n: c.cancelled_unrefunded, label: "Cancelled, customer's money still held", to: "/admin/finance?view=exceptions", allowed: caps.finance },
        { n: c.providers_on_payout_hold, label: "Providers with payouts on hold", to: "/admin/finance?view=exceptions", allowed: caps.finance, quiet: true },
        { n: c.refunds_failed, label: "Failed refunds, last 30 days", to: "/admin/finance?view=exceptions", allowed: caps.finance },
        { n: c.payment_alerts, label: "Payment alerts, last 30 days: mismatches, incomplete refunds, failed reversals, card disputes", to: "/admin/finance?view=exceptions", allowed: caps.finance },
      ]} />

      <div className="grid cols-2">
        <StatusCounts title="Bookings by status" rows={bookings} labels={BOOKING_STATUS} base="/admin/bookings" allowed={caps.bookings} emptyTitle="No bookings yet." />
        <StatusCounts title="Orders by status" rows={orders} labels={ORDER_STATUS} base="/admin/orders" allowed={caps.orders} emptyTitle="No orders yet." />
      </div>

      {money && (
        <section className="stack stack-s" aria-label="Money">
          <h2 className="label">Money, all time, from the ledger</h2>
          <div className="grid cols-2">
            <Panel title="Customer payments" actions={<Link className="btn btn-ghost btn-s" to="/admin/finance">Open finance</Link>}>
              <div className="sums">
                <div><span>Gross payments received</span><Money pence={money.gross} /></div>
                <div><span>Refunded to customers</span><Money pence={money.refunds} /></div>
                <div><span>Transferred to providers, net of reversals</span><Money pence={money.transfers} /></div>
                <div><span>Store purchases recorded from receipts</span><Money pence={money.receiptCosts} /></div>
              </div>
            </Panel>
            <Panel title="Platform revenue">
              <div className="sums">
                <div><span>Service commission</span><Money pence={money.commission} /></div>
                <div><span>Retail product margin</span><Money pence={money.retailMargin} /></div>
                <div><span>Shopping and delivery fees</span><Money pence={money.retailFees} /></div>
                <div className="total"><span>Platform revenue</span><Money pence={money.revenue} /></div>
                <div><span>Driver fees recorded</span><Money pence={money.driverFees} /></div>
                <div><span>Card disputes</span><Money pence={money.disputes} /></div>
                <div className="total"><span>Net before unrecorded costs</span><Money pence={money.netBeforeUnrecordedCosts} /></div>
              </div>
            </Panel>
          </div>
          <p className="small muted">The net figure is platform revenue less recorded driver fees and card disputes. Costs that aren't recorded in the ledger are not deducted, so it is not a profit figure.</p>
        </section>
      )}

      <div className="grid cols-2">
        <Panel title="Launch status" actions={caps.settings ? <Link className="btn btn-ghost btn-s" to="/admin/settings">Settings and launch</Link> : undefined}>
          <div className="stack">
            <div className="row between"><span className="strong">Stripe payments</span><Badge tone={config.stripe ? "green" : "yellow"}>{config.stripe ? "Credentials configured" : "Not configured"}</Badge></div>
            <div className="row between"><span className="strong">Email sending</span><Badge tone={config.email ? "green" : "yellow"}>{config.email ? "Credentials configured" : "Not configured"}</Badge></div>
            <hr />
            <Ready label="Service bookings" ok={config.services.ok} blockers={config.services.blockers} />
            <hr />
            <Ready label="Grocery checkout" ok={config.grocery.ok} blockers={config.grocery.blockers} />
            <hr />
            <Ready label="General retail checkout" ok={config.general.ok} blockers={config.general.blockers} />
          </div>
        </Panel>
        <Panel title="Totals" flush>
          <div className="rows">
            <Total n={c.users} label="Registered accounts" to={caps.users ? "/admin/users" : null} />
            <Total n={c.providers} label="Approved providers" to={caps.applications ? "/admin/applications?kind=provider&status=approved" : null} />
            <Total n={c.drivers} label="Approved shoppers and drivers" to={caps.applications ? "/admin/applications?kind=driver&status=approved" : null} />
            <Total n={c.listings} label="Published service listings" to={caps.catalogue ? "/admin/listings?status=published" : null} />
            <Total n={c.products} label="Published products" to={caps.catalogue ? "/admin/catalogue" : null} />
          </div>
        </Panel>
      </div>
    </div>
  );
}
