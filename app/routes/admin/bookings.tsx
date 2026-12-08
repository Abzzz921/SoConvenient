import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { staffListBookings } from "~/.server/bookings";
import { pageParam, param, q, staffCtx } from "~/.server/load";
import { pageTitle } from "~/components/shell";
import { Badge, Empty, FilterTabs, PageHead, Pager, Panel, SearchForm, StatusBadge } from "~/components/ui";
import { PAYMENT_STATUS, fmtShort, gbp } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "bookings.view");
  const url = new URL(args.request.url);
  const filter = { status: param(url, "status"), q: param(url, "q") };
  const list = await q(staffListBookings(ctx, { ...filter, page: pageParam(url) }));
  return { ...list, filtered: Boolean(filter.status || filter.q) };
}

export const meta = () => pageTitle("Bookings");

/** Short staff-facing names for the stored booking statuses. */
const STATUS: Record<string, string> = {
  matching: "Matching", unassigned: "Unassigned", quote_requested: "Awaiting quote", quoted: "Quoted", accepted: "Awaiting payment", confirmed: "Confirmed",
  en_route: "On the way", in_progress: "In progress", completed: "Completed", disputed: "Under review", cancelled: "Cancelled",
};
const FILTERS = [{ value: "", label: "All" }, { value: "exceptions", label: "Needs attention" }, ...Object.entries(STATUS).map(([value, label]) => ({ value, label }))];

export default function AdminBookings() {
  const d = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l theme-services">
      <PageHead title="Bookings" sub="Every service booking, newest first. “Needs attention” lists bookings with no provider, under review, or with a provider transfer on hold." />
      <div className="stack">
        <FilterTabs param="status" keep={["q"]} options={FILTERS} />
        <SearchForm placeholder="Search by reference, customer or provider" keep={["status"]} />
      </div>
      {d.items.length === 0 ? (
        d.filtered || d.page > 1
          ? <Empty icon="search" title="No bookings match">Try a different status or search.</Empty>
          : <Empty icon="calendar" title="No bookings yet">Service bookings appear here as soon as customers make them.</Empty>
      ) : (
        <Panel flush>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Booking</th><th>Customer</th><th>Service</th><th>Provider</th><th>When</th><th className="right">Total</th><th>Status</th><th>Payment</th></tr></thead>
              <tbody>
                {d.items.map((b) => (
                  <tr key={b.id}>
                    <td className="nowrap"><Link to={`/admin/bookings/${b.id}`}>{b.ref}</Link><span className="tiny muted" style={{ display: "block" }}>Made {fmtShort(b.created_at)}</span></td>
                    <td>{b.customer}</td>
                    <td className="soft">{b.category}</td>
                    <td>{b.provider ?? <span className="muted">Not assigned</span>}</td>
                    <td className="nowrap num">{fmtShort(b.start_at)}</td>
                    <td className="right num nowrap">{b.total_pence == null ? <span className="muted">Not agreed</span> : gbp(b.total_pence)}</td>
                    <td><StatusBadge status={b.status} labels={STATUS} /></td>
                    <td>
                      <div className="row row-s nowrap-row">
                        <StatusBadge status={b.payment_status} labels={PAYMENT_STATUS} />
                        {b.transfer_status === "blocked" && <Badge tone="yellow">Transfer on hold</Badge>}
                        {b.transfer_status === "transferred" && <Badge tone="green">Transferred</Badge>}
                        {b.transfer_status === "reversed" && <Badge tone="red">Transfer reversed</Badge>}
                      </div>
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
