import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listAudit } from "~/.server/admin";
import { can, parseJson } from "~/.server/core";
import { pageParam, param, q, staffCtx } from "~/.server/load";
import { pageTitle } from "~/components/shell";
import { Empty, PageHead, Pager, SearchForm } from "~/components/ui";
import { fmtShort } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "audit");
  const url = new URL(args.request.url);
  const query = param(url, "q");
  const list = await q(listAudit(ctx, { q: query, page: pageParam(url) }));
  // Records link to their admin page only where that page exists and this staff member may open it.
  const paths: Record<string, string | null> = {
    user: can(ctx.user, "users.view") ? "/admin/users/" : null,
    provider: can(ctx.user, "applications") ? "/admin/applications/provider/" : null,
    driver: can(ctx.user, "applications") ? "/admin/applications/driver/" : null,
    booking: can(ctx.user, "bookings.view") ? "/admin/bookings/" : null,
    order: can(ctx.user, "orders.view") ? "/admin/orders/" : null,
    case: can(ctx.user, "support") ? "/admin/support/" : null,
    request: can(ctx.user, "requests") ? "/admin/requests/" : null,
  };
  return {
    page: list.page, hasMore: list.hasMore, query,
    items: list.items.map((a) => {
      const meta = parseJson<unknown>(a.meta, null);
      const details = meta && typeof meta === "object" && !Array.isArray(meta)
        ? Object.entries(meta as Record<string, unknown>).map(([k, v]) => ({ k, v: v === null ? "none" : typeof v === "object" ? JSON.stringify(v) : String(v) }))
        : meta != null ? [{ k: "value", v: JSON.stringify(meta) }] : [];
      const base = a.entity_type && a.entity_id ? paths[a.entity_type] ?? null : null;
      return { id: a.id, action: a.action, entity_type: a.entity_type, entity_id: a.entity_id, reason: a.reason, created_at: a.created_at, actor: a.actor, details, href: base ? `${base}${a.entity_id}` : null };
    }),
  };
}

export const meta = () => pageTitle("Audit log");

export default function AdminAudit() {
  const d = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l">
      <PageHead title="Audit log" sub="A permanent record of sensitive actions: who did what, to which record, and why. Newest first." />
      <SearchForm placeholder="Search action, record ID, staff name or reason" />
      {d.items.length === 0 ? (
        d.query
          ? <Empty icon="search" title="No entries match">Try a different action, record ID, name or reason.</Empty>
          : <Empty icon="file" title="Nothing recorded yet">Entries appear here as staff and the system take audited actions.</Empty>
      ) : (
        <div className="panel">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>When</th><th>By</th><th>Action</th><th>Record</th><th>Reason and details</th></tr>
              </thead>
              <tbody>
                {d.items.map((a) => (
                  <tr key={a.id}>
                    <td className="nowrap muted" style={{ verticalAlign: "top" }}>{fmtShort(a.created_at)}</td>
                    <td className="nowrap" style={{ verticalAlign: "top" }}>{a.actor ?? <span className="muted">System</span>}</td>
                    <td className="nowrap strong" style={{ verticalAlign: "top" }}>{a.action}</td>
                    <td style={{ verticalAlign: "top" }}>
                      {a.entity_type ? (
                        <>
                          <div>{a.entity_type}</div>
                          {a.entity_id && (a.href
                            ? <Link className="small" to={a.href} style={{ overflowWrap: "anywhere" }}>{a.entity_id}</Link>
                            : <div className="small muted" style={{ overflowWrap: "anywhere" }}>{a.entity_id}</div>)}
                        </>
                      ) : <span className="muted">—</span>}
                    </td>
                    <td style={{ verticalAlign: "top", minWidth: 240 }}>
                      {a.reason ? <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{a.reason}</div> : a.details.length === 0 ? <span className="muted">No reason recorded</span> : null}
                      {a.details.length > 0 && (
                        <div className="tiny muted" style={{ marginTop: a.reason ? 4 : 0, overflowWrap: "anywhere" }}>
                          {a.details.map((x) => `${x.k}: ${x.v}`).join(" · ")}
                        </div>
                      )}
                    </td>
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
