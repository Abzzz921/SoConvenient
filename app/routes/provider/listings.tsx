import { Link, redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { q, userCtx } from "~/.server/load";
import { listOwnListings, listableCategories } from "~/.server/providers";
import { Icon } from "~/components/icons";
import { pageTitle, useRoot } from "~/components/shell";
import { ActionButton, Empty, Notice, PageHead, Panel, StatusBadge } from "~/components/ui";
import { fmtDate } from "~/shared/format";
import { priceLabel } from "./shared";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  if (ctx.user.provider !== "approved") throw redirect("/provider");
  const [listings, categories] = await Promise.all([q(listOwnListings(ctx)), q(listableCategories(ctx))]);
  return { listings, canCreate: categories.length > 0 };
}

export const meta = () => pageTitle("Listings");

export default function ProviderListings() {
  const { listings, canCreate } = useLoaderData<typeof loader>();
  const { servicesOpen } = useRoot();
  const newButton = canCreate ? <Link className="btn btn-cobalt" to="/provider/listings/new"><Icon name="plus" size={18} />New listing</Link> : null;
  return (
    <div className="stack stack-l theme-services">
      <PageHead title="Listings" sub="The services customers can find and book. You set the price; SoConvenient keeps a flat 10% commission from what the customer pays." actions={newButton} />
      {!canCreate && (
        <Notice tone="warn">
          You don't have a currently approved service category, so you can't create or publish listings. <Link className="link" to="/provider/profile">Check your categories</Link>
        </Notice>
      )}
      {!servicesOpen && <Notice>Service bookings aren't open on SoConvenient yet, so customers can't book. You can prepare and publish your listings now.</Notice>}
      {listings.length === 0 ? (
        <Empty icon="list" title="No listings yet" action={newButton}>Create a listing for each service you offer, with your own price and the ways customers can book it.</Empty>
      ) : (
        <Panel flush>
          <ul className="rows">
            {listings.map((l) => {
              const hidden = l.status === "published" && !l.category_ok;
              return (
                <li key={l.id} className="stack" style={{ padding: "16px 20px" }}>
                  <div className="row between top">
                    <div className="stack stack-s grow">
                      <Link className="strong" style={{ textDecoration: "none" }} to={`/provider/listings/${l.id}`}>{l.title}</Link>
                      <span className="small muted">{l.category_name} · {priceLabel(l.pricing_type, l.price_pence)} · Updated {fmtDate(l.updated_at)}</span>
                    </div>
                    <StatusBadge status={l.status} />
                  </div>
                  {hidden && <Notice tone="warn">Hidden from customers: your approval for {l.category_name} is missing or has expired.</Notice>}
                  {l.status === "suspended" && <Notice tone="error">Suspended by SoConvenient{l.moderation_note ? `: ${l.moderation_note}` : "."} It can't be edited or published — contact support if you think this is a mistake.</Notice>}
                  {l.status !== "suspended" && l.moderation_note && <p className="small soft">Note from SoConvenient: {l.moderation_note}</p>}
                  <div className="row row-s">
                    <Link className="btn btn-secondary btn-s" to={`/provider/listings/${l.id}`}><Icon name="pen" size={16} />Edit</Link>
                    {l.status === "draft" && <ActionButton action="listing.publish" body={{ id: l.id, publish: true }} className="btn btn-s btn-cobalt" success="Listing published.">Publish</ActionButton>}
                    {l.status === "published" && (
                      <ActionButton action="listing.publish" body={{ id: l.id, publish: false }} className="btn btn-ghost btn-s" confirm="Unpublish this listing? Customers won't be able to find or book it until you publish it again." confirmLabel="Unpublish" success="Listing unpublished.">Unpublish</ActionButton>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </Panel>
      )}
    </div>
  );
}
