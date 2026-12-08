import { Link, redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { q, userCtx } from "~/.server/load";
import { driverWorkspace } from "~/.server/orders";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { Badge, Notice, PageHead, Panel, Stat, StatusBadge } from "~/components/ui";
import { ORDER_STATUS, fmtDate, fmtShort, fmtSlot, gbp } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  if (ctx.user.driver !== "approved") throw redirect("/driver");
  const ws = await q(driverWorkspace(ctx));
  if (ws.profile === null) throw redirect("/driver");
  return {
    history: ws.history, earnings: ws.earnings, feeConfigured: ws.feeConfigured, settlementEnabled: ws.settlementEnabled,
    staffShopper: ws.profile.is_staff_shopper === 1,
  };
}

export const meta = () => pageTitle("History and earnings");

const EARNING_TYPE: Record<string, string> = { fee: "Delivery fee", reimbursement: "Receipt reimbursement" };

export default function DriverHistory() {
  const d = useLoaderData<typeof loader>();
  // Totals are plain sums of the recorded rows below — nothing is estimated or projected.
  const sum = (rows: typeof d.earnings) => rows.reduce((n, e) => n + e.amount_pence, 0);
  const outstanding = d.earnings.filter((e) => e.status !== "settled");
  const settled = d.earnings.filter((e) => e.status === "settled");
  const capped = d.earnings.length >= 200;
  return (
    <div className="stack stack-l">
      <PageHead title="History and earnings" />

      {d.staffShopper && <Notice>You shop as part of the SoConvenient team, paying with company funds, so no reimbursements or fees are recorded against your orders.</Notice>}
      {!d.staffShopper && !d.feeConfigured && <Notice tone="warn">SoConvenient hasn't set a driver fee yet, so deliveries don't record a fee. Receipts you pay for are still recorded for reimbursement.</Notice>}
      {!d.staffShopper && !d.settlementEnabled && <Notice tone="warn">Settlements aren't switched on yet. Amounts below are recorded as owed to you, but none can be marked as paid until SoConvenient enables settlement — nothing here means money has been sent.</Notice>}

      {d.earnings.length > 0 && (
        <div className="stats">
          <Stat value={gbp(sum(outstanding))} label="Recorded, not settled" />
          <Stat value={gbp(sum(settled))} label="Settled" />
          <Stat value={gbp(sum(d.earnings.filter((e) => e.type === "reimbursement")))} label="Of which receipt reimbursements" />
        </div>
      )}

      <Panel title="Recorded amounts" flush>
        {d.earnings.length === 0 ? (
          <div className="panel-body"><p className="muted small">{d.staffShopper ? "Nothing is recorded for team shoppers." : `Nothing recorded yet. A reimbursement is recorded when you deliver an order you paid for at the till${d.feeConfigured ? ", along with the delivery fee" : ""}.`}</p></div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Order</th><th>Type</th><th>Recorded</th><th>Status</th><th className="right">Amount</th></tr></thead>
                <tbody>
                  {d.earnings.map((e) => (
                    <tr key={e.id}>
                      <td className="nowrap num"><Link to={`/driver/orders/${e.order_id}`}>{e.ref}</Link></td>
                      <td className="nowrap">{EARNING_TYPE[e.type] ?? e.type}</td>
                      <td className="nowrap">{fmtDate(e.created_at)}</td>
                      <td className="nowrap">
                        {e.status === "settled"
                          ? <><Badge tone="green">Settled</Badge>{e.settled_at ? <span className="tiny muted" style={{ display: "block", marginTop: 2 }}>{fmtShort(e.settled_at)}{e.settlement_ref ? ` · ref ${e.settlement_ref}` : ""}</span> : null}</>
                          : <Badge tone="yellow">Not settled</Badge>}
                      </td>
                      <td className="right nowrap num strong">{gbp(e.amount_pence)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {capped && <div className="panel-body rule"><p className="small muted">Showing your latest 200 entries; the totals above cover those entries only.</p></div>}
          </>
        )}
      </Panel>

      <Panel title="Past orders" flush>
        {d.history.length === 0 ? <div className="panel-body"><p className="muted small">No past orders yet.</p></div> : (
          <div className="rows">
            {d.history.map((o) => (
              <Link key={o.id} className="rowlink" to={`/driver/orders/${o.id}`}>
                <div className="stack stack-s grow">
                  <span className="strong">{o.branch}</span>
                  <span className="small muted">{fmtSlot(o.slot_date, o.slot_start_min, o.slot_end_min)} · {o.area}{o.delivered_at ? ` · delivered ${fmtShort(o.delivered_at)}` : ""}</span>
                  <div className="row row-s">
                    <StatusBadge status={o.status} labels={ORDER_STATUS} />
                    <span className="small muted num">{o.ref}{o.receipt_pence != null ? ` · till receipt ${gbp(o.receipt_pence)}` : ""}</span>
                  </div>
                </div>
                <Icon name="chevron-right" size={18} className="chev" />
              </Link>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
