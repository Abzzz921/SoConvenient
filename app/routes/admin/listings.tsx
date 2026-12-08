import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { staffListListings } from "~/.server/admin";
import { can } from "~/.server/core";
import { pageParam, param, q, staffCtx } from "~/.server/load";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { ActionButton, Empty, FilterTabs, PageHead, Pager, SearchForm, StatusBadge } from "~/components/ui";
import { fmtShort, gbp } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "catalogue");
  const url = new URL(args.request.url);
  const query = param(url, "q");
  const status = param(url, "status");
  const list = await q(staffListListings(ctx, { q: query, status, page: pageParam(url) }));
  return { ...list, filtered: Boolean(query || status), canApplications: can(ctx.user, "applications") };
}

export const meta = () => pageTitle("Listings");

function price(l: { pricing_type: string; price_pence: number | null }) {
  if (l.pricing_type === "quote") return "By quote";
  if (l.price_pence == null) return "Not set";
  return l.pricing_type === "hourly" ? `${gbp(l.price_pence)} per hour` : gbp(l.price_pence);
}

export default function AdminListings() {
  const d = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l">
      <PageHead title="Service listings" sub="Every listing providers have created. Suspend one to take it out of search and booking." />
      <div className="row between">
        <FilterTabs param="status" keep={["q"]} options={[
          { value: "", label: "All" },
          { value: "published", label: "Published" },
          { value: "draft", label: "Draft" },
          { value: "suspended", label: "Suspended" },
        ]} />
        <SearchForm placeholder="Search listing or provider" keep={["status"]} />
      </div>
      {d.items.length === 0 ? (
        d.filtered
          ? <Empty icon="search" title="No listings match">Try a different status or search term.</Empty>
          : <Empty icon="list" title="No listings yet">Listings appear here when approved providers create them.</Empty>
      ) : (
        <div className="panel">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>Listing</th><th>Provider</th><th>Price</th><th>Status</th><th>Updated</th><th className="right">Moderation</th></tr>
              </thead>
              <tbody>
                {d.items.map((l) => (
                  <tr key={l.id}>
                    <td style={{ minWidth: 220 }}>
                      <div className="strong">
                        {l.status === "published"
                          ? <a href={`/listing/${l.id}`} target="_blank" rel="noreferrer" className="row row-s nowrap-row" style={{ display: "inline-flex" }}>{l.title}<Icon name="external" size={14} /></a>
                          : l.title}
                      </div>
                      <div className="small muted">{l.category}</div>
                      {l.moderation_note && <div className="small soft" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>Moderation note: {l.moderation_note}</div>}
                    </td>
                    <td>
                      {d.canApplications ? <Link to={`/admin/applications/provider/${l.provider_id}`}>{l.provider}</Link> : l.provider}
                      {l.provider_status !== "approved" && <div style={{ marginTop: 4 }}><StatusBadge status={l.provider_status} labels={{ pending: "Provider pending", rejected: "Provider rejected", suspended: "Provider suspended" }} /></div>}
                    </td>
                    <td className="nowrap num">{price(l)}</td>
                    <td><StatusBadge status={l.status} /></td>
                    <td className="nowrap muted">{fmtShort(l.updated_at)}</td>
                    <td className="right">
                      {l.status === "suspended" ? (
                        <ActionButton action="admin.listing.moderate" body={{ id: l.id, action: "restore" }} className="btn btn-secondary btn-s" title="Restore listing" success="Listing restored as a draft"
                          confirm="The listing returns as a draft. The provider must publish it again, which re-runs the eligibility checks."
                          ask={[{ name: "note", label: "Note to the provider", type: "textarea", required: true, hint: "Sent to the provider and recorded in the audit log." }]}>Restore</ActionButton>
                      ) : (
                        <ActionButton action="admin.listing.moderate" body={{ id: l.id, action: "suspend" }} className="btn btn-danger btn-s" title="Suspend listing" success="Listing suspended"
                          confirm={`"${l.title}" is removed from search and booking, and any job offers waiting on it are withdrawn.`}
                          ask={[{ name: "note", label: "Reason", type: "textarea", required: true, hint: "Sent to the provider and recorded in the audit log." }]}>Suspend</ActionButton>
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
