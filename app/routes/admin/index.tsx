import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { overview } from "~/.server/admin";
import { can } from "~/.server/core";
import { q, staffCtx } from "~/.server/load";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { Badge, Blockers, Money, Notice, PageHead, Panel, Stat, StatusBadge } from "~/components/ui";
import { BOOKING_STATUS, ORDER_STATUS } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "staff");
  const o = await q(overview(ctx));
  const finance = can(ctx.user, "finance");
  return {
    counts: o.counts,
    bookings: o.bookings,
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
    <section className="stack" aria-label={title}>
      <h2 className="eyebrow">{title}</h2>
      <div className="grid cols-4">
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
              : <div key={r.status} className="rowlink">{inner}</div>;
          })}
        </div>
      )}
    </Panel>
  );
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
  const { counts: c, bookings, orders, money, config, caps } = useLoaderData<typeof loader>();
  const waiting = c.bookings_unassigned + c.bookings_disputed + c.transfers_blocked + c.orders_unassigned + c.orders_awaiting_sub + c.providers_pending + c.categories_pending
    + c.drivers_pending + c.documents_pending + c.approvals_expiring + c.cases_open + c.requests_new + c.reviews_reported + c.refunds_failed + c.payment_alerts;
  return (
    <div className="stack stack-l">
      <PageHead title="Overview" sub="Live counts from the platform's own records. Tiles are highlighted when something is waiting." />
      {waiting === 0 && <Notice tone="ok">Nothing is waiting for action right now.</Notice>}

      <Tiles title="Service bookings" tiles={[
        { n: c.bookings_unassigned, label: "Bookings with no provider available", to: "/admin/bookings?status=unassigned", allowed: caps.bookings },
        { n: c.bookings_disputed, label: "Bookings under review after a reported problem", to: "/admin/bookings?status=disputed", allowed: caps.bookings },
        { n: c.transfers_blocked, label: "Provider transfers blocked", to: caps.finance ? "/admin/finance" : "/admin/bookings?status=exceptions", allowed: caps.finance || caps.bookings },
        { n: c.awaiting_confirmation, label: "Completed, not yet confirmed by the customer", to: "/admin/bookings?status=completed", allowed: caps.bookings, quiet: true },
      ]} />

      <Tiles title="Shopping orders" tiles={[
        { n: c.orders_unassigned, label: "Placed orders with no shopper", to: "/admin/orders?status=unassigned", allowed: caps.orders },
        { n: c.orders_awaiting_sub, label: "Orders waiting on a substitution decision", to: "/admin/orders?status=awaiting_substitution", allowed: caps.orders },
      ]} />

      <Tiles title="Applications and eligibility" tiles={[
        { n: c.providers_pending, label: "Provider applications to review", to: "/admin/applications?kind=provider&status=pending", allowed: caps.applications },
        { n: c.drivers_pending, label: "Shopper and driver applications to review", to: "/admin/applications?kind=driver&status=pending", allowed: caps.applications },
        { n: c.categories_pending, label: "Category requests from approved providers", to: "/admin/applications?kind=provider&status=approved", allowed: caps.applications },
        { n: c.documents_pending, label: "Documents submitted and not yet reviewed", to: "/admin/applications?kind=provider", allowed: caps.applications },
        { n: c.approvals_expiring, label: "Category approvals expired or expiring within 30 days", to: "/admin/applications?kind=provider&status=approved", allowed: caps.applications },
      ]} />

      <Tiles title="Support and moderation" tiles={[
        { n: c.cases_open, label: "Support cases not resolved", to: "/admin/support", allowed: caps.support },
        { n: c.requests_new, label: "New custom requests", to: "/admin/requests?status=new", allowed: caps.requests },
        { n: c.reviews_reported, label: "Reported reviews awaiting a decision", to: "/admin/reviews?filter=reported", allowed: caps.reviews },
      ]} />

      <Tiles title="Payment exceptions, last 30 days" tiles={[
        { n: c.refunds_failed, label: "Refunds that failed", to: "/admin/finance", allowed: caps.finance },
        { n: c.payment_alerts, label: "Payment alerts recorded (mismatches, incomplete refunds, failed reversals, card disputes)", to: "/admin/finance", allowed: caps.finance },
      ]} />

      <Tiles title="Marketplace totals" tiles={[
        { n: c.users, label: "Registered accounts", to: "/admin/users", allowed: caps.users, quiet: true },
        { n: c.providers, label: "Approved providers", to: "/admin/applications?kind=provider&status=approved", allowed: caps.applications, quiet: true },
        { n: c.drivers, label: "Approved shoppers and drivers", to: "/admin/applications?kind=driver&status=approved", allowed: caps.applications, quiet: true },
        { n: c.listings, label: "Published service listings", to: "/admin/listings?status=published", allowed: caps.catalogue, quiet: true },
        { n: c.products, label: "Published products", to: "/admin/catalogue", allowed: caps.catalogue, quiet: true },
      ]} />

      <div className="grid cols-2">
        <StatusCounts title="Bookings by status" rows={bookings} labels={BOOKING_STATUS} base="/admin/bookings" allowed={caps.bookings} emptyTitle="No bookings have been made yet." />
        <StatusCounts title="Orders by status" rows={orders} labels={ORDER_STATUS} base="/admin/orders" allowed={caps.orders} emptyTitle="No orders have been placed yet." />
      </div>

      {money && (
        <section className="stack" aria-label="Money">
          <h2 className="eyebrow">Money, all time, from the ledger</h2>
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
          <Notice>The net figure is platform revenue less recorded driver fees and card disputes. Costs that aren't recorded in the ledger are not deducted, so it is not a profit figure.</Notice>
        </section>
      )}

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
    </div>
  );
}
