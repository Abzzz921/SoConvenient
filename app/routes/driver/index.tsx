import { Link, useLoaderData, useNavigate, type LoaderFunctionArgs } from "react-router";
import { q, userCtx } from "~/.server/load";
import { driverWorkspace } from "~/.server/orders";
import { Icon } from "~/components/icons";
import { pageTitle, useRoot } from "~/components/shell";
import { ActionButton, ActionForm, Badge, Empty, Field, Notice, PageHead, Panel, Stat, StatusBadge, useLiveRefresh } from "~/components/ui";
import { ORDER_STATUS, fmtDate, fmtSlot } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  const ws = await q(driverWorkspace(ctx));
  if (ws.profile === null) return { state: "apply" as const, previous: null };
  const p = ws.profile;
  const details = { legal_name: p.legal_name, phone: p.phone, base_postcode: p.base_postcode, vehicle: p.vehicle, areas: p.areas };
  if (p.status === "rejected") return { state: "apply" as const, previous: { ...details, reason: p.review_reason } };
  if (p.status !== "approved") return { state: "status" as const, status: p.status, reason: p.review_reason, details, documents: ws.documents.length };
  if (!ws.eligible) return { state: "ineligible" as const, checksExpireAt: p.checks_expire_at, active: ws.active, now: ws.now };
  return {
    state: "dashboard" as const, name: p.legal_name, available: p.available === 1, staffShopper: p.is_staff_shopper === 1, checksExpireAt: p.checks_expire_at,
    offers: ws.offers, queue: ws.queue, active: ws.active, feeConfigured: ws.feeConfigured, now: ws.now,
  };
}

export const meta = () => pageTitle("Shopper and driver portal");

function useData() {
  return useLoaderData<typeof loader>();
}
type Data = ReturnType<typeof useData>;
type Dash = Extract<Data, { state: "dashboard" }>;

export default function DriverHome() {
  const d = useData();
  if (d.state === "apply") return <Apply d={d} />;
  if (d.state === "status") return <ApplicationStatus d={d} />;
  if (d.state === "ineligible") return <Ineligible d={d} />;
  return <Dashboard d={d} />;
}

// Application ------------------------------------------------------------------------------------------
function Apply({ d }: { d: Extract<Data, { state: "apply" }> }) {
  const prev = d.previous;
  return (
    <div className="stack stack-l theme-shop">
      <PageHead eyebrow="Shopper & driver portal" title={prev ? "Apply again" : "Shop and deliver with SoConvenient"}
        sub="Shoppers buy a customer's list in store and deliver it to their door. Applying is free, and every application is reviewed before any orders are offered." />
      {prev && (
        <Notice tone="error">
          <b>Your last application wasn't approved.</b>
          {prev.reason ? <> Reason given: {prev.reason}</> : null} You can update your details below and apply again.
        </Notice>
      )}
      <Panel title="Your application">
        <ActionForm action="driver.apply" submit={prev ? "Apply again" : "Submit application"} submitClass="btn btn-tangerine" success="Application submitted.">
          <div className="fields-2">
            <Field label="Full legal name" name="legal_name" maxLength={120} autoComplete="name" required defaultValue={prev?.legal_name ?? ""} hint="As it appears on your ID and driving licence." />
            <Field label="Mobile phone" name="phone" type="tel" autoComplete="tel" required defaultValue={prev?.phone ?? ""} />
          </div>
          <div className="fields-2">
            <Field label="Base postcode" name="base_postcode" autoComplete="postal-code" maxLength={10} required defaultValue={prev?.base_postcode ?? ""} />
            <Field label="Vehicle" name="vehicle" maxLength={80} defaultValue={prev?.vehicle ?? ""} placeholder="e.g. Small van, hatchback, cargo bike" hint="Optional." />
          </div>
          <Field label="Postcode areas you can cover" name="areas" maxLength={600} defaultValue={prev?.areas.join(", ") ?? ""} placeholder="RM, IG11, E6" hint="Optional. Separate areas with commas." />
          <p className="small muted">After you apply you can upload your ID, driving licence, insurance and other evidence for review.</p>
        </ActionForm>
      </Panel>
    </div>
  );
}

function ApplicationStatus({ d }: { d: Extract<Data, { state: "status" }> }) {
  const suspended = d.status === "suspended";
  return (
    <div className="stack stack-l theme-shop">
      <PageHead eyebrow="Shopper & driver portal" title={suspended ? "Account suspended" : "Application under review"}
        actions={<StatusBadge status={d.status} labels={{ pending: "Awaiting review" }} />}
        sub={suspended ? undefined : "You can't be offered orders until SoConvenient approves your application."} />
      {suspended ? (
        <Notice tone="error">
          <b>SoConvenient has suspended your shopper account.</b>
          {d.reason ? <> Reason given: {d.reason}</> : null} You won't be offered orders. <Link className="link" to="/support">Contact support</Link> if you'd like this looked at again.
        </Notice>
      ) : (
        <Notice tone="info" icon="file">
          {d.documents === 0
            ? <>You haven't added any documents yet. Reviewers usually need photo ID, your driving licence and vehicle insurance. </>
            : <>{d.documents} document{d.documents === 1 ? "" : "s"} added. </>}
          <Link className="link" to="/driver/profile#documents">{d.documents === 0 ? "Add documents" : "Manage documents"}</Link>
        </Notice>
      )}
      <Panel title="What you sent">
        <dl className="dl">
          <dt>Legal name</dt><dd>{d.details.legal_name}</dd>
          <dt>Phone</dt><dd>{d.details.phone}</dd>
          <dt>Base postcode</dt><dd>{d.details.base_postcode}</dd>
          <dt>Vehicle</dt><dd>{d.details.vehicle || "—"}</dd>
          <dt>Areas</dt><dd>{d.details.areas.join(", ") || "—"}</dd>
        </dl>
      </Panel>
      {!suspended && <p className="small muted">We'll send you a notification when there's a decision.</p>}
    </div>
  );
}

function Ineligible({ d }: { d: Extract<Data, { state: "ineligible" }> }) {
  const expired = d.checksExpireAt != null && d.checksExpireAt <= d.now;
  return (
    <div className="stack stack-l theme-shop">
      <PageHead eyebrow="Shopper & driver portal" title="You can't take orders right now" />
      <Notice tone="warn">
        {expired
          ? <>Your checks expired on {fmtDate(d.checksExpireAt)}. Upload current documents and SoConvenient will review them before orders are offered to you again. </>
          : <>Your account isn't currently eligible for orders. </>}
        <Link className="link" to={expired ? "/driver/profile#documents" : "/support"}>{expired ? "Update documents" : "Contact support"}</Link>
      </Notice>
      {d.active.length > 0 && <ActiveOrders orders={d.active} />}
      <p className="small muted">Your <Link className="link" to="/driver/history">history and earnings</Link> are still available.</p>
    </div>
  );
}

function ActiveOrders({ orders }: { orders: Dash["active"] }) {
  return (
  <Panel title="Your orders" flush>
    {orders.length === 0 ? <div className="panel-body"><p className="muted small">Nothing in progress. Orders you accept appear here until they're delivered.</p></div> : (
      <div className="rows">
        {orders.map((o) => (
          <Link key={o.id} className="rowlink" to={`/driver/orders/${o.id}`}>
            <div className="stack stack-s grow">
              <span className="strong">{o.branch}</span>
              <span className="small muted">{fmtSlot(o.slot_date, o.slot_start_min, o.slot_end_min)} · {o.area} · {items(o.item_count)}</span>
              <div className="row row-s"><StatusBadge status={o.status} labels={{ ...ORDER_STATUS, assigned: "Ready to shop", awaiting_substitution: "Waiting for customer" }} /><span className="small muted num">{o.ref}</span></div>
            </div>
            <Icon name="chevron-right" size={18} className="chev" />
          </Link>
        ))}
      </div>
    )}
  </Panel>
  );
}

// Dashboard --------------------------------------------------------------------------------------------
function Dashboard({ d }: { d: Dash }) {
  useLiveRefresh(20_000);
  const { retailOpen } = useRoot();
  const expiringSoon = d.checksExpireAt != null && d.checksExpireAt - d.now < 30 * 86_400_000;
  return (
    <div className="stack stack-l theme-shop">
      <PageHead eyebrow="Shopper & driver portal" title={d.name}
        actions={<>
          <Badge tone={d.available ? "green" : "plain"}>{d.available ? "Available" : "Unavailable"}</Badge>
          <ActionButton action="driver.available" body={{ available: !d.available }} className={d.available ? "btn btn-secondary btn-s" : "btn btn-tangerine btn-s"} success={d.available ? "You're now unavailable." : "You're now available."}>
            <Icon name="power" size={16} />{d.available ? "Go unavailable" : "Go available"}
          </ActionButton>
        </>} />
      {!retailOpen && <Notice tone="warn">Shopping checkout isn't open on SoConvenient at the moment, so customers can't place new orders.</Notice>}
      {expiringSoon && <Notice tone="warn">Your checks are valid until {fmtDate(d.checksExpireAt)}. After that you won't be offered orders until current documents are reviewed. <Link className="link" to="/driver/profile#documents">Update documents</Link></Notice>}
      {d.staffShopper
        ? <Notice icon="info">You shop as part of the SoConvenient team, paying with company funds, so no reimbursements or fees are recorded against your orders.</Notice>
        : !d.feeConfigured && <Notice icon="info">SoConvenient hasn't set a driver fee yet, so delivering an order doesn't record a fee. Receipts you pay for are still recorded for reimbursement.</Notice>}

      <div className="grid cols-3">
        <Stat value={d.active.length} label={d.active.length === 1 ? "Order in progress" : "Orders in progress"} />
        <Stat value={d.offers.length} label="Offered to you" alert={d.offers.length > 0} />
        <Stat value={d.available ? d.queue.length : "—"} label={d.available ? "In the open queue" : "Open queue hidden while unavailable"} />
      </div>

      <ActiveOrders orders={d.active} />

      {d.offers.length > 0 && (
        <section className="stack">
          <h2 style={{ fontSize: "1.25rem" }}>Offered to you</h2>
          <div className="grid cols-2">{d.offers.map((o) => <OrderCard key={o.id} order={o} offered />)}</div>
        </section>
      )}

      <section className="stack">
        <h2 style={{ fontSize: "1.25rem" }}>Open queue</h2>
        {!d.available ? (
          <Empty icon="power" title="You're unavailable">Switch to available to see and accept paid orders that nobody has taken yet. Orders SoConvenient offers to you directly show either way.</Empty>
        ) : d.queue.length === 0 ? (
          <Empty icon="bag" title="No open orders">Paid orders waiting for a shopper appear here. This page checks for new ones while it's open.</Empty>
        ) : (
          <div className="grid cols-2">{d.queue.map((o) => <OrderCard key={o.id} order={o} />)}</div>
        )}
      </section>
    </div>
  );
}

const items = (n: number) => `${n} item${n === 1 ? "" : "s"}`;

function OrderCard({ order: o, offered = false }: { order: Dash["queue"][number]; offered?: boolean }) {
  const navigate = useNavigate();
  return (
    <article className="card stack">
      <div className="row between top">
        <div className="stack stack-s grow">
          <h3>{o.branch}</h3>
          <span className="small muted num">{o.ref}</span>
        </div>
        <Badge tone="orange" dot={false}>{items(o.item_count)}</Badge>
      </div>
      <dl className="dl">
        <dt>Deliver</dt><dd>{fmtSlot(o.slot_date, o.slot_start_min, o.slot_end_min)}</dd>
        <dt>Store</dt><dd>{o.branch}, {o.branch_postcode}</dd>
        <dt>Deliver to</dt><dd>{o.area} <span className="muted small">— full address shared once you accept</span></dd>
      </dl>
      <div className="row">
        <ActionButton action="driver.accept" body={{ order_id: o.id }} className="btn btn-tangerine" success="Order accepted — it's yours." onDone={() => navigate(`/driver/orders/${o.id}`)}>Accept order</ActionButton>
        {offered && <ActionButton action="driver.decline" body={{ order_id: o.id }} className="btn btn-secondary" confirm="Decline this order? It will be left for another shopper." confirmLabel="Decline">Decline</ActionButton>}
        <Link className="btn btn-ghost" to={`/driver/orders/${o.id}`}>View list</Link>
      </div>
    </article>
  );
}
