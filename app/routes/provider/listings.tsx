import { Link, redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { q, userCtx } from "~/.server/load";
import { listOwnListings, listableCategories } from "~/.server/providers";
import { Icon } from "~/components/icons";
import { pageTitle, useRoot } from "~/components/shell";
import { ActionButton, Empty, FilterTabs, Notice, PageHead, Panel, StatusBadge } from "~/components/ui";
import { fmtDate } from "~/shared/format";
import { priceLabel } from "./shared";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  if (ctx.user.provider !== "approved") throw redirect("/provider");
  const archivedView = new URL(args.request.url).searchParams.get("show") === "archived";
  const [listings, categories] = await Promise.all([q(listOwnListings(ctx, { archived: archivedView })), q(listableCategories(ctx))]);
  return { listings, canCreate: categories.length > 0, archivedView };
}

export const meta = () => pageTitle("Listings");

export default function ProviderListings() {
  const { listings, canCreate, archivedView } = useLoaderData<typeof loader>();
  const { servicesOpen } = useRoot();
  const newButton = canCreate ? <Link className="btn" to="/provider/listings/new"><Icon name="plus" size={18} />New listing</Link> : null;
  return (
    <div className="stack stack-l">
      <PageHead title="Listings" sub="You set the price; SoConvenient keeps a flat 10% commission from what the customer pays." actions={newButton} />
      {!canCreate && (
        <Notice tone="warn">
          You don't have a currently approved service category, so you can't create or publish listings. <Link className="link" to="/provider/profile">Check your categories</Link>
        </Notice>
      )}
      {!servicesOpen && <Notice>Service bookings aren't open on SoConvenient yet, so customers can't book. You can prepare and publish your listings now.</Notice>}
      <FilterTabs param="show" options={[{ value: "", label: "Listings" }, { value: "archived", label: "Archived" }]} />
      {archivedView ? (
        listings.length === 0 ? <Empty title="Nothing archived">Listings you archive are kept here and can be restored.</Empty> : (
          <Panel flush>
            <ul className="rows">
              {listings.map((l) => (
                <li key={l.id} className="row between" style={{ padding: "13px 18px" }}>
                  <div className="stack grow" style={{ gap: 2, minWidth: 200 }}>
                    <span className="strong">{l.title}</span>
                    <span className="small muted">{l.category_name} · {priceLabel(l.pricing_type, l.price_pence)} · Archived {fmtDate(l.archived_at)}</span>
                  </div>
                  <ActionButton action="listing.restore" body={{ id: l.id }} className="btn btn-secondary btn-s" success="Listing restored as a draft.">Restore</ActionButton>
                </li>
              ))}
            </ul>
          </Panel>
        )
      ) : listings.length === 0 ? (
        <Empty title="No listings yet">Create one for each service you offer.</Empty>
      ) : (
        <Panel flush>
          <ul className="rows">
            {listings.map((l) => {
              const hidden = l.status === "published" && !l.category_ok;
              return (
                <li key={l.id} className="stack stack-s" style={{ padding: "13px 18px" }}>
                  <div className="row between">
                    <div className="stack grow" style={{ gap: 2, minWidth: 200 }}>
                      <Link className="strong" style={{ textDecoration: "none" }} to={`/provider/listings/${l.id}`}>{l.title}</Link>
                      <span className="small muted">{l.category_name} · {priceLabel(l.pricing_type, l.price_pence)} · Updated {fmtDate(l.updated_at)}</span>
                    </div>
                    <StatusBadge status={l.status} />
                    <div className="row row-s">
                      <Link className="btn btn-secondary btn-s" to={`/provider/listings/${l.id}`}>Edit</Link>
                      {l.status === "draft" && <ActionButton action="listing.publish" body={{ id: l.id, publish: true }} className="btn btn-secondary btn-s" success="Listing published.">Publish</ActionButton>}
                      {l.status === "draft" && (
                        <ActionButton action="listing.archive" body={{ id: l.id }} className="btn btn-ghost btn-s" confirm="The listing moves to Archived. Its past bookings and reviews are kept, and you can restore it at any time." confirmLabel="Archive" success="Listing archived.">Archive</ActionButton>
                      )}
                      {l.status === "published" && (
                        <ActionButton action="listing.publish" body={{ id: l.id, publish: false }} className="btn btn-ghost btn-s" confirm="Unpublish this listing? Customers won't be able to find or book it until you publish it again." confirmLabel="Unpublish" success="Listing unpublished.">Unpublish</ActionButton>
                      )}
                    </div>
                  </div>
                  {hidden && <Notice tone="warn">{l.checks_expired
                    ? <>Hidden from customers: a document your approval for {l.category_name} relies on has expired. <Link className="link" to="/provider/profile#documents">Add the current one</Link></>
                    : <>Hidden from customers: your approval for {l.category_name} is missing or has expired.</>}</Notice>}
                  {l.status === "suspended" && <Notice tone="error">Suspended by SoConvenient{l.moderation_note ? `: ${l.moderation_note}` : "."} It can't be edited or published — contact support if you think this is a mistake.</Notice>}
                  {l.status !== "suspended" && l.moderation_note && <p className="small soft">Note from SoConvenient: {l.moderation_note}</p>}
                </li>
              );
            })}
          </ul>
        </Panel>
      )}
    </div>
  );
}
