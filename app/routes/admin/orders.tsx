import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { pageParam, param, q, staffCtx } from "~/.server/load";
import { staffListOrders } from "~/.server/orders";
import { pageTitle } from "~/components/shell";
import { Empty, FilterTabs, PageHead, Pager, Panel, SearchForm, StatusBadge } from "~/components/ui";
import { PAYMENT_STATUS, fmtSlot, gbp } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "orders.view");
  const url = new URL(args.request.url);
  const filter = { status: param(url, "status"), q: param(url, "q") };
  const list = await q(staffListOrders(ctx, { ...filter, page: pageParam(url) }));
  return { ...list, filtered: Boolean(filter.status || filter.q) };
}

export const meta = () => pageTitle("Orders");

/** Short staff-facing names for the stored order statuses. */
const STATUS: Record<string, string> = {
  pending_payment: "Awaiting payment", placed: "Placed", assigned: "Assigned", shopping: "Shopping", awaiting_substitution: "Waiting for customer",
  purchased: "Purchased", en_route: "Out for delivery", delivered: "Delivered", cancelled: "Cancelled",
};
const FILTERS = [{ value: "", label: "All" }, { value: "unassigned", label: "Needs a shopper" }, ...Object.entries(STATUS).map(([value, label]) => ({ value, label }))];

export default function AdminOrders() {
  const d = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l">
      <PageHead title="Orders" sub="Newest first. “Needs a shopper” lists paid orders nobody has taken yet." />
      <div className="stack">
        <FilterTabs param="status" keep={["q"]} options={FILTERS} />
        <SearchForm placeholder="Search by reference or customer" keep={["status"]} />
      </div>
      {d.items.length === 0 ? (
        d.filtered || d.page > 1
          ? <Empty title="No orders match" />
          : <Empty title="No orders yet" />
      ) : (
        <Panel flush>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Order</th><th>Customer</th><th>Delivery window</th><th>Shopper</th><th className="right">Total</th><th>Status and payment</th></tr></thead>
              <tbody>
                {d.items.map((o) => (
                  <tr key={o.id}>
                    <td className="nowrap"><Link to={`/admin/orders/${o.id}`}>{o.ref}</Link><span className="tiny muted" style={{ display: "block" }}>{o.branch}</span></td>
                    <td>{o.customer}</td>
                    <td className="nowrap num">{fmtSlot(o.slot_date, o.slot_start_min, o.slot_end_min)}</td>
                    <td>{o.driver ?? <span className="muted">Not assigned</span>}</td>
                    <td className="right num nowrap">{gbp(o.total_pence)}</td>
                    <td className="nowrap">
                      <StatusBadge status={o.status} labels={STATUS} />
                      <div><StatusBadge status={o.payment_status} labels={PAYMENT_STATUS} /></div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      <Pager page={d.page} hasMore={d.hasMore} />
    </div>
  );
}
