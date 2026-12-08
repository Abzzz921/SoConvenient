import { Link, data, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { getPublicListing, getPublicProvider } from "~/.server/providers";
import { Avatar, RatingLine, ReviewRow, priceLabel } from "~/components/cards";
import { Icon } from "~/components/icons";
import { pageTitle, useRoot } from "~/components/shell";
import { Badge, Notice } from "~/components/ui";
import { durationLabel, fileUrl, gbp } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const listing = await getPublicListing(ctx, args.params.id!);
  if (!listing) throw data({ message: "Not found." }, { status: 404 });
  const provider = await getPublicProvider(ctx, listing.provider_id);
  return { listing, reviews: provider?.reviews.slice(0, 6) ?? [], stats: provider?.stats ?? null, bio: provider?.profile.bio ?? null };
}

export const meta = ({ data: d }: { data?: { listing: { title: string; display_name: string; description: string } } }) =>
  pageTitle(d ? `${d.listing.title} — ${d.listing.display_name}` : "Service", d?.listing.description.slice(0, 150));

export default function Listing() {
  const { listing: l, reviews, stats, bio } = useLoaderData<typeof loader>();
  const { servicesOpen } = useRoot();
  const bookable = l.bookable === 1;
  return (
    <div className="wrap section-tight">
      <div className="stack">
        <Link className="back" to={`/services/${l.category_slug}`}><Icon name="arrow-left" size={16} />{l.parent_name ? `${l.parent_name} · ` : ""}{l.category_name}</Link>
        <div className="split split-wide">
          <div className="stack stack-l">
            <header className="stack">
              <h1>{l.title}</h1>
              <div className="row">
                <RatingLine rating={l.rating} count={l.review_count} />
                {l.online === 1 && <Badge tone="green">Online now</Badge>}
                {l.urgent_available === 1 && <span className="small muted">Takes urgent jobs</span>}
              </div>
            </header>
            {l.image_key && <div className="thumb" style={{ aspectRatio: "16 / 9", width: "100%", borderRadius: "var(--r-lg)" }}><img src={fileUrl(l.image_key)} alt={l.title} /></div>}
            <p className="soft" style={{ whiteSpace: "pre-wrap", maxWidth: "68ch" }}>{l.description}</p>
            <hr />
            <section className="stack">
              <h2>Provider</h2>
              <Link to={`/pro/${l.provider_id}`} className="row nowrap-row" style={{ textDecoration: "none" }}>
                <Avatar name={l.display_name} image={l.avatar_key} />
                <span className="grow"><b>{l.display_name}</b><br /><span className="small muted">{l.provider_type === "company" ? "Company" : "Independent provider"} · {l.uk_wide === 1 ? "Covers the whole UK" : l.areas.length ? `Covers ${l.areas.join(", ")}` : "Service area not set"}{stats ? ` · ${stats.completed} completed ${stats.completed === 1 ? "booking" : "bookings"}` : ""}</span></span>
                <Icon name="chevron-right" className="muted" />
              </Link>
              {bio && <p className="soft small" style={{ whiteSpace: "pre-wrap", maxWidth: "68ch" }}>{bio.length > 320 ? `${bio.slice(0, 320)}…` : bio}</p>}
            </section>
            <hr />
            <section className="stack stack-s">
              <h2>Reviews</h2>
              {reviews.length === 0 ? <p className="muted">No reviews yet. Reviews can only be left by customers after a completed booking.</p> : (
                <>
                  <ul className="rows">{reviews.map((r) => <ReviewRow key={r.id} r={{ ...r, listing_title: null }} />)}</ul>
                  <div><Link className="link" to={`/pro/${l.provider_id}`}>See all reviews</Link></div>
                </>
              )}
            </section>
          </div>
          <aside className="sticky">
            <div className="card stack">
              <div className="stack stack-s">
                <span className="strong num" style={{ fontSize: "1.5rem", letterSpacing: "-0.02em" }}>{priceLabel(l)}</span>
                <span className="muted small">{l.pricing_type === "fixed" ? "Fixed price for the job" : l.pricing_type === "hourly" ? "Charged for the hours you book" : "The provider sends a price for you to approve"}</span>
              </div>
              <dl className="dl">
                {l.pricing_type === "hourly" && l.min_minutes ? <><dt>Minimum</dt><dd>{durationLabel(l.min_minutes)}</dd></> : null}
                {l.pricing_type !== "hourly" && <><dt>Typical length</dt><dd>{durationLabel(l.duration_minutes)}</dd></>}
                {l.urgent_available === 1 && <><dt>Urgent</dt><dd>{l.urgent_price_pence != null ? `${gbp(l.urgent_price_pence)}${l.pricing_type === "hourly" ? " / hr" : ""}` : "Same price"}</dd></>}
                <dt>Booking fee</dt><dd>None</dd>
              </dl>
              {!servicesOpen ? <Notice icon="info">Bookings haven't opened yet, so this provider can't be booked at the moment.</Notice>
                : !bookable ? <Notice tone="warn">Bookings in this category aren't open at the moment.</Notice>
                : l.allow_manual === 1 ? <Link className="btn btn-block" to={`/book/${l.id}`}>Request this provider</Link>
                : <Link className="btn btn-block" to={`/book?category=${l.category_id}`}>Request via automatic matching</Link>}
              <p className="small muted">Nothing is charged until the provider accepts and you choose to pay.</p>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
