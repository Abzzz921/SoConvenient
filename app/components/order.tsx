// The shopping order page, shared by the customer, the shopper/driver (or a prospective one) and staff.
import { useState, type ReactNode } from "react";
import { Link, useRevalidator } from "react-router";
import type { getOrder } from "~/.server/orders";
import { ORDER_STATUS, PAYMENT_STATUS, fileUrl, fmtShort, fmtTime, gbp } from "~/shared/format";
import { Icon } from "./icons";
import { AddressBlock, EVENT_LABELS, LocationCard, LocationSharer, PaymentsPanel, directionsUrl, startCheckout, usePaymentReturn } from "./job";
import { ActionButton, ActionForm, Badge, DialogButton, Field, FileLinks, MoneyField, Notice, PageHead, Panel, StatusBadge, TextareaField, Thread, Timeline, Uploader, toast, useLiveRefresh, type ThreadData } from "./ui";

export type OrderData = Awaited<ReturnType<typeof getOrder>>;
type Item = OrderData["items"][number];
type Sub = OrderData["substitutions"][number];

const STAGES = ["Placed", "Shopper assigned", "Shopping", "Purchased", "Out for delivery", "Delivered"];
const STAGE_OF: Record<string, number> = { placed: 0, assigned: 1, shopping: 2, awaiting_substitution: 2, purchased: 3, en_route: 4, delivered: 6 };
const LIVE = new Set(["pending_payment", "placed", "assigned", "shopping", "awaiting_substitution", "purchased", "en_route"]);
const ITEM_STATUS: Record<string, string> = { pending: "To find", found: "Found", unavailable: "Unavailable", substituted: "Replaced" };

export function OrderView({ data, thread, back, children }: { data: OrderData; thread: ThreadData | null; back: string; children?: ReactNode }) {
  const { order: o, viewer } = data;
  const checking = usePaymentReturn();
  useLiveRefresh(viewer === "customer" && o.status === "awaiting_substitution" ? 8_000 : 15_000, LIVE.has(o.status));
  const stage = STAGE_OF[o.status];
  const openSubs = data.substitutions.filter((s) => s.status === "proposed");
  const worker = viewer === "driver";
  return (
    <div className="stack stack-l theme-shop">
      <PageHead back={back} backLabel={viewer === "customer" ? "Your orders" : viewer === "staff" ? "All orders" : "Your dashboard"} eyebrow={`Order ${o.ref}`} title={data.branch?.name ?? "Shopping order"}
        actions={<StatusBadge status={o.status} labels={viewer === "customer" ? ORDER_STATUS : { ...ORDER_STATUS, awaiting_substitution: "Waiting for customer" }} />} />
      {stage != null && (
        <ol className="steps" aria-label="Progress">
          {STAGES.map((s, i) => <li key={s} className={i < stage ? "done" : i === stage ? "now done" : undefined}><span>{s}</span></li>)}
        </ol>
      )}
      {checking && <Notice tone="info">Checking your payment with Stripe…</Notice>}
      <div className="split">
        <div className="stack stack-l">
          {viewer === "customer" && <CustomerActions data={data} openSubs={openSubs} />}
          {(viewer === "driver" || viewer === "prospect") && <DriverActions data={data} />}
          <Panel title={worker && ["shopping", "awaiting_substitution"].includes(o.status) ? "Shopping list" : "Items"} flush>
            <div style={{ padding: "4px 20px" }}>
              {data.items.map((i) => <ItemRow key={i.id} item={i} data={data} sub={openSubs.find((s) => s.order_item_id === i.id) ?? null} />)}
            </div>
          </Panel>
          {worker && o.status === "shopping" && <PurchaseForm data={data} blocked={data.items.some((i) => i.status === "pending") || openSubs.length > 0} />}
          {thread && viewer !== "prospect" && <Panel title="Messages"><Thread type="order" id={o.id} thread={thread} now={data.now} closedNote="Messaging opens once a shopper is assigned." /></Panel>}
          {viewer !== "prospect" && <Panel title="Activity"><Timeline events={data.events} labels={EVENT_LABELS} /></Panel>}
        </div>
        <aside className="stack sticky">
          <Panel title="Summary" actions={viewer !== "driver" && viewer !== "prospect" ? <StatusBadge status={o.payment_status} labels={PAYMENT_STATUS} /> : undefined}>
            <div className="sums">
              <div><span className="muted">Items</span><span className="num">{gbp(o.items_pence)}</span></div>
              <div><span className="muted">Shopping and delivery</span><span className="num">{gbp(o.fee_pence)}</span></div>
              {o.adjust_pence !== 0 && <div><span className="muted">Adjustment</span><span className="num">{gbp(o.adjust_pence)}</span></div>}
              <div className="total"><span>Total</span><span className="num">{gbp(o.total_pence)}</span></div>
              {viewer !== "driver" && viewer !== "prospect" && <>
                {o.paid_pence > 0 && <div><span className="muted">Paid</span><span className="num">{gbp(o.paid_pence)}</span></div>}
                {o.refunded_pence > 0 && <div><span className="muted">Refunded</span><span className="num">{gbp(o.refunded_pence)}</span></div>}
                {o.due_pence > 0 && o.status !== "cancelled" && <div className="strong"><span>Due</span><span className="num">{gbp(o.due_pence)}</span></div>}
              </>}
              {o.receipt_pence != null && <div><span className="muted">Till receipt</span><span className="num">{gbp(o.receipt_pence)}</span></div>}
            </div>
            {o.total_pence !== o.placed_total_pence && viewer === "customer" && <p className="small muted" style={{ marginTop: 12 }}>Originally {gbp(o.placed_total_pence)}. The total changes only for items that were unavailable, replaced with your approval, or cheaper on the shelf.</p>}
          </Panel>
          <Panel title="Delivery">
            <dl className="dl">
              <dt>Window</dt><dd>{o.slot}</dd>
              <dt>Deliver to</dt><dd>{o.address ? <AddressBlock address={o.address} directions={worker && ["purchased", "en_route"].includes(o.status)} /> : <>{o.area} <span className="muted small">— full address shared once you accept</span></>}</dd>
              <dt>Store</dt><dd>{data.branch?.name}<br /><span className="small muted">{data.branch?.address}, {data.branch?.postcode}</span>
                {worker && data.branch && ["assigned", "shopping"].includes(o.status) && <><br /><a className="link small" href={directionsUrl(`${data.branch.address}, ${data.branch.postcode}`)} target="_blank" rel="noreferrer">Open directions in Maps</a></>}</dd>
              <dt>If unavailable</dt><dd>{o.substitution_pref === "ask" ? "Ask before replacing" : "Refund the item — no replacements"}</dd>
              {data.customer && <><dt>Customer</dt><dd>{data.customer.name}{data.customer.phone ? <> · <a className="link" href={`tel:${data.customer.phone.replace(/\s/g, "")}`}>{data.customer.phone}</a></> : null}</dd></>}
              {data.driver && <><dt>Shopper</dt><dd>{data.driver.name}{data.driver.staff ? " (SoConvenient team)" : ""}{data.driver.phone ? ` · ${data.driver.phone}` : ""}</dd></>}
              {o.cancel_reason && <><dt>Cancelled</dt><dd>{o.cancel_reason}</dd></>}
            </dl>
            {o.proof_key && <div style={{ marginTop: 16 }}><div className="label" style={{ marginBottom: 8 }}>Proof of delivery</div><FileLinks keys={[o.proof_key]} /></div>}
            {o.receipt_key && <div style={{ marginTop: 16 }}><div className="label" style={{ marginBottom: 8 }}>Receipt</div><FileLinks keys={[o.receipt_key]} /></div>}
          </Panel>
          {worker && <LocationSharer type="order" id={o.id} active={["shopping", "awaiting_substitution", "purchased", "en_route"].includes(o.status)} />}
          {(viewer === "customer" || viewer === "staff") && <LocationCard location={data.location} now={data.now} expected={o.status === "en_route"} who="Your shopper" />}
          {(viewer === "customer" || viewer === "staff") && <PaymentsPanel payments={data.payments} />}
          {data.cases.length > 0 && (
            <Panel title="Support cases" flush>
              <div className="rows">{data.cases.map((c) => (
                <Link key={c.id} className="rowlink" to={viewer === "staff" ? `/admin/support/${c.id}` : `/account/support/${c.id}`}><span className="strong small">{c.ref}</span><StatusBadge status={c.status} /><Icon name="chevron-right" size={18} className="chev" /></Link>
              ))}</div>
            </Panel>
          )}
          {viewer === "customer" && <Link className="btn btn-ghost btn-s" to={`/support?order=${o.id}`}>Get help with this order</Link>}
          {children}
        </aside>
      </div>
    </div>
  );
}

function ItemRow({ item: i, data, sub }: { item: Item; data: OrderData; sub: Sub | null }) {
  const worker = data.viewer === "driver";
  const shopping = worker && ["shopping", "awaiting_substitution"].includes(data.order.status);
  const removed = i.status === "unavailable";
  return (
    <div className="line-item" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
      <div className="thumb thumb-s">{i.image_key ? <img src={fileUrl(i.image_key)} alt="" loading="lazy" /> : <Icon name="bag" />}</div>
      <div className="grow stack stack-s" style={{ minWidth: 160 }}>
        <div>
          <div className="strong" style={removed ? { textDecoration: "line-through", color: "var(--ink-3)" } : undefined}>{i.name}</div>
          <div className="small muted">{[i.variant_label, i.unit].filter(Boolean).join(" · ")}{i.status === "substituted" ? `${i.variant_label || i.unit ? " · " : ""}replaces ${i.ordered_name}` : ""}</div>
          {worker && i.unit_cost_pence != null && !removed && <div className="small muted">Expected shelf price {gbp(i.unit_cost_pence)} each</div>}
        </div>
        <div className="row row-s">
          <StatusBadge status={i.status === "pending" && !shopping ? "placed" : i.status} labels={{ ...ITEM_STATUS, placed: "Ordered" }} />
          {sub && <Badge tone="yellow">{worker ? `Waiting for customer until ${fmtTime(sub.expires_at)}` : "Needs your decision"}</Badge>}
          {removed && data.viewer === "customer" && <span className="small muted">Not charged</span>}
        </div>
        {shopping && i.status === "pending" && !sub && <ItemTools item={i} canSubstitute={data.order.substitution_pref === "ask"} />}
        {shopping && i.status === "found" && <div><ActionButton action="driver.itemUnavailable" body={{ item_id: i.id }} className="btn btn-ghost btn-s" confirm={`Mark ${i.name} as unavailable after all? It will be removed and refunded.`} confirmLabel="Mark unavailable">Undo — not available</ActionButton></div>}
      </div>
      <div className="right num" style={{ marginLeft: "auto" }}>
        <div className="strong">{gbp((removed ? i.ordered_qty : i.qty) * (removed ? i.ordered_unit_price_pence : i.unit_price_pence))}</div>
        <div className="small muted">{removed ? i.ordered_qty : i.qty} × {gbp(removed ? i.ordered_unit_price_pence : i.unit_price_pence)}</div>
      </div>
    </div>
  );
}

function ItemTools({ item: i, canSubstitute }: { item: Item; canSubstitute: boolean }) {
  return (
    <div className="row row-s">
      <ActionButton<{ approvalRequired: boolean }> action="driver.itemFound" body={{ item_id: i.id }} className="btn btn-s" success="Marked as found."><Icon name="check" size={16} />Found</ActionButton>
      <DialogButton label="Different price" className="btn btn-secondary btn-s" title={`Shelf price for ${i.name}`}>
        {(close) => (
          <ActionForm<{ approvalRequired: boolean }> action="driver.itemFound" extra={{ item_id: i.id }} submit="Save shelf price" onDone={close}>
            <MoneyField name="unit_cost_gbp" label="Price on the shelf (each)" required />
            <p className="small muted">A lower price is passed on to the customer. A higher price is sent to them to approve before you buy it.</p>
          </ActionForm>
        )}
      </DialogButton>
      {canSubstitute && (
        <DialogButton label="Suggest replacement" className="btn btn-secondary btn-s" title={`Replacement for ${i.name}`}>
          {(close) => (
            <ActionForm action="driver.substitute" extra={{ item_id: i.id }} submit="Send to customer" success="Sent to the customer for approval." onDone={close}>
              <Field name="name" label="Replacement product" required maxLength={120} />
              <div className="fields-2">
                <Field name="variant_label" label="Size or variant (optional)" maxLength={60} />
                <Field name="qty" label="Quantity" type="number" min={1} max={99} defaultValue={i.qty} required />
              </div>
              <MoneyField name="unit_cost_gbp" label="Price on the shelf (each)" required />
              <div className="field"><span className="label">Photo (optional)</span><Uploader name="image_key" purpose="substitution" label="Add a photo of the replacement" /></div>
              <TextareaField name="note" label="Note (optional)" maxLength={300} />
              <p className="small muted">Don't put it in the trolley until the customer approves. If they don't reply in time the item is removed and refunded.</p>
            </ActionForm>
          )}
        </DialogButton>
      )}
      <ActionButton action="driver.itemUnavailable" body={{ item_id: i.id }} className="btn btn-danger btn-s" confirm={`Mark ${i.name} as unavailable? It will be removed and the customer refunded.`} confirmLabel="Mark unavailable">Unavailable</ActionButton>
    </div>
  );
}

function PurchaseForm({ data, blocked }: { data: OrderData; blocked: boolean }) {
  const nothing = data.items.every((i) => i.qty === 0);
  return (
    <Panel title="At the till">
      {blocked ? <p className="muted small">Deal with every item on the list — and wait for any customer decisions — before paying.</p> : nothing ? (
        <div className="stack">
          <Notice tone="warn">Nothing on this order was available. Closing it cancels the order and refunds the customer in full.</Notice>
          <div><ActionButton action="driver.purchased" body={{ order_id: data.order.id }} className="btn btn-danger" confirm="Close this order with nothing bought? The customer is refunded in full." confirmLabel="Close order">Close order — nothing available</ActionButton></div>
        </div>
      ) : (
        <ActionForm action="driver.purchased" extra={{ order_id: data.order.id }} submit="Confirm purchase" submitClass="btn btn-tangerine" success="Purchase recorded.">
          <MoneyField name="receipt_gbp" label="Till receipt total" hint="The amount actually paid in store." required />
          <div className="field"><span className="label">Receipt photo</span><Uploader name="receipt_key" purpose="receipt" pdf label="Add the receipt" /></div>
        </ActionForm>
      )}
    </Panel>
  );
}

function SubstitutionCard({ sub, item, now }: { sub: Sub; item: Item | undefined; now: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const revalidator = useRevalidator();
  const expired = sub.expires_at <= now;
  async function approve() {
    setBusy(true);
    setError(null);
    const res = await startCheckout("order.substitution", { substitution_id: sub.id, approve: true });
    if (res.redirected) return; // paying the difference on Stripe
    setBusy(false);
    if (res.error) setError(res.error);
    else { toast("Approved. Your shopper has been told."); void revalidator.revalidate(); }
  }
  const was = item ? item.qty * item.unit_price_pence : 0;
  const next = sub.qty * sub.unit_price_pence;
  return (
    <div className="card card-flat stack">
      <div className="row between top">
        <b>{sub.kind === "replacement" ? "Replacement suggested" : "Higher price on the shelf"}</b>
        <Badge tone="yellow">Reply by {fmtTime(sub.expires_at)}</Badge>
      </div>
      <div className="row top nowrap-row">
        {sub.image_key && <a className="thumb thumb-m" href={fileUrl(sub.image_key)} target="_blank" rel="noreferrer"><img src={fileUrl(sub.image_key)} alt="Suggested replacement" /></a>}
        <div className="grow stack stack-s">
          {item && sub.kind === "replacement" && <div className="small muted">Instead of {item.ordered_name} ({item.qty} × {gbp(item.unit_price_pence)})</div>}
          <div className="strong">{sub.name}{sub.variant_label ? ` · ${sub.variant_label}` : ""}</div>
          <div className="num">{sub.qty} × {gbp(sub.unit_price_pence)} = <b>{gbp(next)}</b>{item ? <span className="muted"> ({next > was ? `${gbp(next - was)} more` : next < was ? `${gbp(was - next)} less` : "same price"})</span> : null}</div>
          {sub.note && <div className="small soft">{sub.note}</div>}
        </div>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {expired ? <p className="small muted">The time to respond has passed. The item will be removed and refunded.</p> : (
        <div className="row">
          <button type="button" className="btn btn-tangerine" disabled={busy} onClick={approve}>{busy && <span className="spinner" />}Approve</button>
          <ActionButton action="order.substitution" body={{ substitution_id: sub.id, approve: false }} className="btn btn-secondary" success="Item removed. You won't be charged for it.">No thanks — refund it</ActionButton>
        </div>
      )}
      <p className="small muted">If the new total is more than you've paid, you'll be asked to pay the difference before anything is bought. If you don't reply in time, the item is removed and refunded — never swapped without your say-so.</p>
    </div>
  );
}

function CustomerActions({ data, openSubs }: { data: OrderData; openSubs: Sub[] }) {
  const o = data.order;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function pay() {
    setBusy(true);
    setError(null);
    const res = await startCheckout("order.pay", { order_id: o.id });
    if (!res.redirected) { setError(res.error); setBusy(false); }
  }
  const cancel = (
    <ActionButton action="order.cancel" body={{ order_id: o.id }} className="btn btn-danger" title="Cancel this order?" confirmLabel="Cancel order" success="Order cancelled."
      confirm={o.paid_pence > 0 ? "You'll be refunded in full to your original payment method." : "Nothing has been charged."} ask={[{ name: "reason", label: "Reason", type: "textarea", required: true }]}>Cancel order</ActionButton>
  );
  return (
    <Panel title="What happens next">
      <div className="stack">
        {o.status === "pending_payment" && <>
          <p className="soft">Your order isn't placed until payment succeeds. Your delivery window is held for a short time.</p>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="row"><button type="button" className="btn btn-tangerine btn-l" disabled={busy} onClick={pay}>{busy ? <span className="spinner" /> : <Icon name="lock" size={18} />}Pay {gbp(o.due_pence)}</button>{cancel}</div>
        </>}
        {o.status === "placed" && <><Notice tone="info" icon="clock">Paid and placed. We're assigning a shopper for your {o.slot} window.</Notice><div className="row">{cancel}</div></>}
        {o.status === "assigned" && <><Notice tone="ok">{data.driver?.name ?? "A shopper"} will shop your order. You'll be told when they're in store.</Notice><div className="row">{cancel}</div></>}
        {o.status === "shopping" && <Notice tone="ok">{data.driver?.name ?? "Your shopper"} is in store now. Keep an eye out — they may ask you about replacements.</Notice>}
        {openSubs.map((s) => <SubstitutionCard key={s.id} sub={s} item={data.items.find((i) => i.id === s.order_item_id)} now={data.now} />)}
        {o.status === "awaiting_substitution" && openSubs.length === 0 && <Notice tone="info">Thanks — your shopper has your answer.</Notice>}
        {o.status === "purchased" && <Notice tone="ok">Your items have been bought and will be on their way shortly.</Notice>}
        {o.status === "en_route" && <Notice tone="ok" icon="van">Your order is out for delivery.</Notice>}
        {o.status === "delivered" && <Notice tone="ok">Delivered {fmtShort(o.delivered_at)}.{o.refunded_pence > 0 ? ` ${gbp(o.refunded_pence)} was refunded for items that weren't bought or cost less.` : ""}</Notice>}
        {o.status === "cancelled" && <Notice>This order was cancelled{o.refunded_pence > 0 ? ` and ${gbp(o.refunded_pence)} was refunded to your original payment method` : o.paid_pence === 0 ? " before any payment was taken" : ""}.</Notice>}
      </div>
    </Panel>
  );
}

function DriverActions({ data }: { data: OrderData }) {
  const o = data.order;
  if (data.viewer === "prospect") {
    return (
      <Panel title="Open order">
        <div className="stack">
          <p className="soft">Shop this list at {data.branch?.name} and deliver to {o.area} in the {o.slot} window. Accepting shows you the full address.</p>
          <div className="row"><ActionButton action="driver.accept" body={{ order_id: o.id }} className="btn btn-tangerine" success="Order accepted — it's yours.">Accept order</ActionButton></div>
        </div>
      </Panel>
    );
  }
  return (
    <Panel title="Your next step">
      <div className="stack">
        {o.status === "assigned" && <>
          <p className="soft">Head to {data.branch?.name}. Start shopping when you're in store — the customer is told straight away.</p>
          <div className="row"><ActionButton action="driver.start" body={{ order_id: o.id }} className="btn btn-tangerine" success="Shopping started.">Start shopping</ActionButton></div>
        </>}
        {o.status === "shopping" && <p className="soft">Work through the list below. Record anything that's missing or priced differently, then confirm the purchase at the till.</p>}
        {o.status === "awaiting_substitution" && <Notice tone="warn" icon="clock">Waiting for the customer to decide. Carry on with the rest of the list — don't buy the item in question until they approve.</Notice>}
        {o.status === "purchased" && <>
          <p className="soft">Everything's bought. Start the delivery when you leave the store.</p>
          <div className="row"><ActionButton action="driver.enRoute" body={{ order_id: o.id }} className="btn btn-tangerine" success="Customer notified you're on the way."><Icon name="navigation" size={18} />Start delivery</ActionButton></div>
        </>}
        {o.status === "en_route" && (
          <ActionForm action="driver.delivered" extra={{ order_id: o.id }} submit="Mark as delivered" submitClass="btn btn-tangerine" success="Delivery recorded.">
            <div className="field"><span className="label">Proof of delivery photo</span><Uploader name="proof_key" purpose="proof" label="Add a delivery photo" /></div>
            <TextareaField name="note" label="Delivery note" hint="A photo or a note saying who received the order is required." maxLength={300} />
          </ActionForm>
        )}
        {o.status === "delivered" && <Notice tone="ok">Delivered {fmtShort(o.delivered_at)}. Thank you.</Notice>}
        {o.status === "cancelled" && <Notice>This order was cancelled.</Notice>}
      </div>
    </Panel>
  );
}
