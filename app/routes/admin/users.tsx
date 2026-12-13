import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listUsers } from "~/.server/admin";
import { pageParam, param, q, staffCtx } from "~/.server/load";
import { pageTitle } from "~/components/shell";
import { Empty, FilterTabs, PageHead, Pager, SearchForm, StatusBadge } from "~/components/ui";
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

/** Staff roles and marketplace profiles as plain text, e.g. "Admin, provider (approved)". */
function roles(u: { roles: string | null; provider: string | null; driver: string | null }): string | null {
  const parts = [
    ...(u.roles ? u.roles.split(",").map((r) => label(r)) : []),
    u.provider ? `Provider (${u.provider})` : null,
    u.driver ? `Shopper (${u.driver})` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

export default function AdminUsers() {
  const d = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l">
      <PageHead title="Users" />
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
          ? <Empty title="No accounts match" />
          : <Empty title="No accounts yet" />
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
                    <td className="nowrap"><Link to={`/admin/users/${u.id}`}>{u.name}</Link></td>
                    <td className="soft nowrap">{u.email ?? <span className="muted">Restricted</span>}</td>
                    <td className="nowrap">{label(u.account_type)}</td>
                    <td>{roles(u) ?? <span className="muted">Customer</span>}</td>
                    <td className="nowrap"><StatusBadge status={u.status} /></td>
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
