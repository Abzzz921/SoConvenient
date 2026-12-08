import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { staffListCases } from "~/.server/comms";
import { pageParam, param, q, staffCtx } from "~/.server/load";
import { pageTitle } from "~/components/shell";
import { Badge, Empty, FilterTabs, PageHead, Pager, SearchForm, StatusBadge } from "~/components/ui";
import { ago } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "support");
  const url = new URL(args.request.url);
  const status = param(url, "status");
  const query = param(url, "q");
  const list = await q(staffListCases(ctx, { status, q: query, page: pageParam(url) }));
  return { ...list, status, filtered: Boolean(status || query), now: ctx.now };
}

export const meta = () => pageTitle("Support");

// "pending" is stored when staff sent the last message; "open" when the customer did.
const CASE_STATUS: Record<string, string> = { open: "Needs a reply", pending: "Waiting for customer", resolved: "Resolved" };

export default function AdminSupport() {
  const d = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l">
      <PageHead title="Support" sub="Cases opened by customers, providers, shoppers and visitors. Unresolved cases are listed first, most recently active at the top." />
      <div className="row between">
        <FilterTabs param="status" keep={["q"]} options={[
          { value: "", label: "All" },
          { value: "mine", label: "Assigned to me" },
          { value: "open", label: "Needs a reply" },
          { value: "pending", label: "Waiting for customer" },
          { value: "resolved", label: "Resolved" },
        ]} />
        <SearchForm placeholder="Search reference, subject or email" keep={["status"]} />
      </div>
      {d.items.length === 0 ? (
        d.status === "mine" ? <Empty icon="check" title="Nothing assigned to you">Unresolved cases you take on appear here.</Empty>
          : d.filtered ? <Empty icon="search" title="No cases match">Try a different status or search term.</Empty>
          : <Empty icon="message" title="No support cases yet">Cases appear here when someone contacts support or reports a problem.</Empty>
      ) : (
        <div className="panel">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>Case</th><th>From</th><th>Status</th><th>Assigned to</th><th>Last activity</th></tr>
              </thead>
              <tbody>
                {d.items.map((c) => (
                  <tr key={c.id}>
                    <td style={{ minWidth: 220 }}>
                      <Link to={`/admin/support/${c.id}`}>{c.subject}</Link>
                      <div className="small muted row row-s" style={{ marginTop: 2 }}>{c.ref}{c.kind === "dispute" && <Badge tone="red" dot={false}>Dispute</Badge>}</div>
                    </td>
                    <td>{c.requester ?? <span className="muted">Unknown</span>}</td>
                    <td><StatusBadge status={c.status} labels={CASE_STATUS} /></td>
                    <td>{c.assignee ?? <span className="muted">Unassigned</span>}</td>
                    <td className="nowrap muted">{ago(c.updated_at, d.now)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <Pager page={d.page} hasMore={d.hasMore} />
    </div>
  );
}
