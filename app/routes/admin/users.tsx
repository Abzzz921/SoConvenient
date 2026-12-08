import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listUsers } from "~/.server/admin";
import { pageParam, param, q, staffCtx } from "~/.server/load";
import { pageTitle } from "~/components/shell";
import { Badge, Empty, FilterTabs, PageHead, Pager, SearchForm, StatusBadge } from "~/components/ui";
import { fmtDate, label } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "users.view");
  const url = new URL(args.request.url);
  const query = param(url, "q");
  const filter = param(url, "filter");
  const list = await q(listUsers(ctx, { q: query, filter, page: pageParam(url) }));
  return { ...list, filtered: Boolean(query || filter) };
}

export const meta = () => pageTitle("Users");

export default function AdminUsers() {
  const d = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l">
      <PageHead title="Users" sub="Every registered account: customers, providers, shoppers and staff." />
      <div className="row between">
        <FilterTabs param="filter" keep={["q"]} options={[
          { value: "", label: "All" },
          { value: "staff", label: "Staff" },
          { value: "providers", label: "Providers" },
          { value: "drivers", label: "Shoppers and drivers" },
          { value: "suspended", label: "Suspended" },
        ]} />
        <SearchForm placeholder="Search name or email" keep={["filter"]} />
      </div>
      {d.items.length === 0 ? (
        d.filtered
          ? <Empty icon="search" title="No accounts match">Try a different name, email address or filter.</Empty>
          : <Empty icon="users" title="No accounts yet">Accounts appear here as people register.</Empty>
      ) : (
        <div className="panel">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>Name</th><th>Email</th><th>Account</th><th>Roles</th><th>Status</th><th>Joined</th></tr>
              </thead>
              <tbody>
                {d.items.map((u) => (
                  <tr key={u.id}>
                    <td><Link to={`/admin/users/${u.id}`}>{u.name}</Link></td>
                    <td className="soft" style={{ overflowWrap: "anywhere" }}>{u.email}</td>
                    <td>{label(u.account_type)}</td>
                    <td>
                      <div className="row row-s">
                        {u.roles?.split(",").map((r) => <Badge key={r} tone="ink" dot={false}>{label(r)}</Badge>)}
                        {u.provider && <Badge tone={u.provider === "approved" ? "blue" : "plain"} dot={false}>Provider · {u.provider}</Badge>}
                        {u.driver && <Badge tone={u.driver === "approved" ? "orange" : "plain"} dot={false}>Shopper · {u.driver}</Badge>}
                        {!u.roles && !u.provider && !u.driver && <span className="muted">Customer</span>}
                      </div>
                    </td>
                    <td><StatusBadge status={u.status} /></td>
                    <td className="nowrap muted">{fmtDate(u.created_at)}</td>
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
