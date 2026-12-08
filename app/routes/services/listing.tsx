import { Link, data, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { getPublicListing, getPublicProvider } from "~/.server/providers";
import { Avatar, RatingLine, priceLabel } from "~/components/cards";
import { Icon, Stars } from "~/components/icons";
import { pageTitle, useRoot } from "~/components/shell";
import { Badge, Notice, Panel } from "~/components/ui";
import { durationLabel, fileUrl, fmtDate, gbp } from "~/shared/format";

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
    <div className="wrap section-tight theme-services">
      <div className="stack stack-l">
        <Link className="back" to={`/services/${l.category_slug}`}><Icon name="arrow-left" size={16} />{l.category_name}</Link>
        <div className="split split-wide">
          <div className="stack stack-l">
            <header className="stack">
              <span className="eyebrow">{l.parent_name ? `${l.parent_name} · ` : ""}{l.category_name}</span>
              <h1>{l.title}</h1>
              <div className="row">
                {l.online === 1 && <Badge tone="green">Online now</Badge>}
                {l.urgent_available === 1 && <Badge tone="orange">Takes urgent jobs</Badge>}
                <RatingLine rating={l.rating} count={l.review_count} />
              </div>
            </header>
            {l.image_key && <div className="thumb" style={{ aspectRatio: "16 / 9", width: "100%", borderRadius: "var(--r-lg)" }}><img src={fileUrl(l.image_key)} alt={l.title} /></div>}
            <section className="stack"><h2 style={{ fontSize: "1.3rem" }}>About this service</h2><p className="soft" style={{ whiteSpace: "pre-wrap", maxWidth: "68ch" }}>{l.description}</p></section>
            <Panel title="Your provider">
              <div className="stack">
                <Link to={`/pro/${l.provider_id}`} className="row nowrap-row" style={{ textDecoration: "none" }}>
                  <Avatar name={l.display_name} image={l.avatar_key} />
                  <span className="grow"><b>{l.display_name}</b><br /><span className="small muted">{l.provider_type === "company" ? "Company" : "Independent provider"} · {l.uk_wide === 1 ? "Covers the whole UK" : l.areas.length ? `Covers ${l.areas.join(", ")}` : "Service area not set"}</span></span>
                  <Icon name="chevron-right" className="muted" />
                </Link>
                {bio && <p className="soft small" style={{ whiteSpace: "pre-wrap" }}>{bio.length > 320 ? `${bio.slice(0, 320)}…` : bio}</p>}
                {stats && <p className="small muted">{stats.completed} completed {stats.completed === 1 ? "booking" : "bookings"} on SoConvenient · approved by our team</p>}
              </div>
            </Panel>
            <section className="stack">
              <h2 style={{ fontSize: "1.3rem" }}>Reviews</h2>
              {reviews.length === 0 ? <p className="muted">No reviews yet. Reviews can only be left by customers after a completed booking.</p> : (
                <div className="stack">
                  {reviews.map((r) => (
                    <div key={r.id} className="card stack stack-s">
                      <div className="row between"><span className="row row-s"><Stars value={r.rating} /><b>{r.author}</b></span><span className="small muted">{fmtDate(r.created_at)}</span></div>
                      {r.body && <p className="soft" style={{ whiteSpace: "pre-wrap" }}>{r.body}</p>}
                    </div>
                  ))}
                  <div><Link className="link" to={`/pro/${l.provider_id}`}>See all reviews</Link></div>
                </div>
              )}
            </section>
          </div>
          <aside className="sticky">
            <div className="card stack">
              <div className="stack stack-s">
                <span className="display" style={{ fontSize: "2.2rem" }}>{priceLabel(l)}</span>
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
                : l.allow_manual === 1 ? <Link className="btn btn-cobalt btn-l btn-block" to={`/book/${l.id}`}>Request this provider</Link>
                : <Link className="btn btn-cobalt btn-l btn-block" to={`/book?category=${l.category_id}`}>Request via automatic matching</Link>}
              <p className="small muted">Nothing is charged until the provider accepts and you choose to pay.</p>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
