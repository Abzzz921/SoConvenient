import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listApplications } from "~/.server/admin";
import { pageParam, param, q, staffCtx } from "~/.server/load";
import { pageTitle } from "~/components/shell";
import { Empty, FilterTabs, PageHead, Pager, SearchForm, StatusBadge } from "~/components/ui";
import { fmtShort } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "applications");
  const url = new URL(args.request.url);
  const kind: "provider" | "driver" = param(url, "kind") === "driver" ? "driver" : "provider";
  const status = param(url, "status");
  const query = param(url, "q");
  const list = await q(listApplications(ctx, { kind, status, q: query, page: pageParam(url) }));
  return { ...list, kind, status, filtered: Boolean(status || query) };
}

export const meta = () => pageTitle("Applications");

const KINDS = [
  { value: "provider", label: "Service providers" },
  { value: "driver", label: "Shoppers and drivers" },
] as const;

export default function AdminApplications() {
  const d = useLoaderData<typeof loader>();
  const provider = d.kind === "provider";
  // Switching between providers and drivers keeps the status filter but starts from the first page.
  const kindHref = (kind: string) => `?kind=${kind}${d.status ? `&status=${encodeURIComponent(d.status)}` : ""}`;
  return (
    <div className="stack stack-l">
      <PageHead title="Applications" sub="Pending applications are listed first." />
      <nav className="tabs" aria-label="Application type">
        {KINDS.map((k) => <Link key={k.value} className="tab" to={kindHref(k.value)} aria-current={d.kind === k.value ? "page" : undefined} preventScrollReset>{k.label}</Link>)}
      </nav>
      <div className="row between">
        <FilterTabs param="status" keep={["kind", "q"]} options={[
          { value: "", label: "All" },
          { value: "pending", label: "Pending" },
          { value: "approved", label: "Approved" },
          { value: "rejected", label: "Rejected" },
          { value: "suspended", label: "Suspended" },
        ]} />
        <SearchForm placeholder="Search name or email" keep={["kind", "status"]} />
      </div>
      {d.items.length === 0 ? (
        d.filtered
          ? <Empty title="No applications match" />
          : <Empty title={provider ? "No provider applications yet" : "No shopper or driver applications yet"} />
      ) : (
        <div className="panel">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{provider ? "Provider" : "Applicant"}</th><th>Email</th><th>Status</th><th>Submitted</th><th className="right">Documents to review</th>
                  <th className={provider ? "right" : undefined}>{provider ? "Categories to review" : "Type"}</th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((a) => (
                  <tr key={a.user_id}>
                    <td className="nowrap"><Link to={`/admin/applications/${d.kind}/${a.user_id}`}>{a.name}</Link></td>
                    <td className="soft nowrap">{a.email}</td>
                    <td className="nowrap"><StatusBadge status={a.status} /></td>
                    <td className="nowrap muted">{fmtShort(a.submitted_at)}</td>
                    <td className="right num">{a.docs_pending > 0 ? <span className="strong">{a.docs_pending}</span> : <span className="muted">0</span>}</td>
                    {provider
                      ? <td className="right num">{Number(a.extra) > 0 ? <span className="strong">{Number(a.extra)}</span> : <span className="muted">0</span>}</td>
                      : <td className="nowrap">{Number(a.extra) === 1 ? "Staff shopper" : <span className="muted">Applicant</span>}</td>}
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
