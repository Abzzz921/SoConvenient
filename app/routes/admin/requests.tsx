import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { staffListRequests } from "~/.server/comms";
import { pageParam, param, q, staffCtx } from "~/.server/load";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { Badge, Empty, FilterTabs, PageHead, Pager, StatusBadge } from "~/components/ui";
import { ago } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "requests");
  const url = new URL(args.request.url);
  const status = param(url, "status");
  const list = await q(staffListRequests(ctx, { status, page: pageParam(url) }));
  return { ...list, status, now: ctx.now };
}

export const meta = () => pageTitle("Custom requests");

const REQUEST_STATUS: Record<string, string> = { new: "New", info_requested: "Information requested", approved: "Approved for follow-up", declined: "Declined" };
const KIND: Record<string, string> = { service: "Service", product: "Product", other: "Something else" };

export default function AdminRequests() {
  const d = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l">
      <PageHead title="Custom requests" sub="Things customers asked for that aren't in the catalogue. Each one needs a reply; nothing is fulfilled automatically." />
      <FilterTabs param="status" options={[
        { value: "", label: "All" },
        { value: "new", label: "New" },
        { value: "info_requested", label: "Information requested" },
        { value: "approved", label: "Approved" },
        { value: "declined", label: "Declined" },
      ]} />
      {d.items.length === 0 ? (
        d.status
          ? <Empty icon="search" title="No requests with this status">Choose another status to see other requests.</Empty>
          : <Empty icon="sparkle" title="No custom requests yet">Requests appear here when a customer asks for something that isn't listed.</Empty>
      ) : (
        <div className="panel">
          <div className="rows">
            {d.items.map((r) => (
              <Link key={r.id} className="rowlink" to={`/admin/requests/${r.id}`}>
                <div className="grow stack" style={{ gap: 4 }}>
                  <div className="strong" style={{ overflowWrap: "anywhere" }}>{r.title}</div>
                  <div className="small muted">{r.ref} · {r.requester}{r.postcode ? ` · ${r.postcode}` : ""} · {ago(r.created_at, d.now)}</div>
                  <div className="row row-s">
                    <StatusBadge status={r.status} labels={REQUEST_STATUS} />
                    <Badge dot={false}>{KIND[r.kind] ?? r.kind}</Badge>
                  </div>
                </div>
                <Icon name="chevron-right" size={18} className="chev" />
              </Link>
            ))}
          </div>
        </div>
      )}
      <Pager page={d.page} hasMore={d.hasMore} />
    </div>
  );
}
