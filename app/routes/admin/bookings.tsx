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
  matching: "Matching", unassigned: "Needs allocating", quote_requested: "Awaiting quotes", quoted: "Quotes sent", accepted: "Awaiting payment", confirmed: "Confirmed",
  en_route: "On the way", in_progress: "In progress", completed: "Completed", disputed: "Under review", cancelled: "Cancelled",
};
const FILTERS = [
  { value: "", label: "All" }, { value: "exceptions", label: "Needs attention" }, { value: "open", label: "Open requests" }, { value: "upcoming", label: "Confirmed and live" },
  ...Object.entries(STATUS).map(([value, label]) => ({ value, label })), { value: "refunded", label: "Refunded" },
];

export default function AdminBookings() {
  const d = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l">
      <PageHead title="Bookings" sub="Newest first. Open requests and “Needs attention” list emergencies first, then the longest waiting. “Confirmed and live” is in start order."
        actions={<Link className="btn btn-secondary btn-s" to="/admin/providers">Find providers</Link>} />
      <div className="stack">
        <FilterTabs param="status" keep={["q"]} options={FILTERS} />
        <SearchForm placeholder="Search by reference, customer or provider" keep={["status"]} />
      </div>
      {d.items.length === 0 ? (
        d.filtered || d.page > 1
          ? <Empty title="No bookings match" />
          : <Empty title="No bookings yet" />
      ) : (
        <Panel flush>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Booking</th><th>Customer</th><th>Provider</th><th>When</th><th className="right">Total</th><th>Status and payment</th></tr></thead>
              <tbody>
                {d.items.map((b) => (
                  <tr key={b.id}>
                    <td className="nowrap">
                      <Link to={`/admin/bookings/${b.id}`}>{b.ref}</Link>{b.urgent === 1 && <> <Badge tone="orange">Emergency</Badge></>}
                      <span className="tiny muted" style={{ display: "block" }}>{b.category} · {b.pricing_type === "quote" ? `quotation${b.quotes ? `, ${b.quotes} quote${b.quotes === 1 ? "" : "s"}` : ""}` : b.pricing_type === "hourly" ? "hourly" : "fixed price"}</span>
                    </td>
                    <td>{b.customer}</td>
                    <td>{b.provider ?? <span className="muted">Not assigned</span>}</td>
                    <td className="nowrap num">{b.timing === "asap" && !b.provider ? "As soon as possible" : fmtShort(b.start_at)}</td>
                    <td className="right num nowrap">
                      {b.total_pence == null ? <span className="muted">Not agreed</span> : gbp(b.total_pence)}
                      {b.commission_pence != null && <span className="tiny muted" style={{ display: "block" }}>{gbp(b.commission_pence)} commission</span>}
                      {b.refunded_pence > 0 && <span className="tiny muted" style={{ display: "block" }}>{gbp(b.refunded_pence)} refunded</span>}
                    </td>
                    <td className="nowrap">
                      <StatusBadge status={b.status} labels={STATUS} />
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
