import { Link, data, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { getPublicProvider } from "~/.server/providers";
import { Avatar, ListingCard, RatingLine } from "~/components/cards";
import { Icon, Stars } from "~/components/icons";
import { pageTitle, useRoot } from "~/components/shell";
import { ActionButton, Badge, Empty } from "~/components/ui";
import { fmtDate } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const provider = await getPublicProvider(ctx, args.params.id!);
  if (!provider) throw data({ message: "Not found." }, { status: 404 });
  return provider;
}

export const meta = ({ data: d }: { data?: { profile: { display_name: string; bio: string | null } } }) => pageTitle(d?.profile.display_name ?? "Provider", d?.profile.bio?.slice(0, 150));

export default function ProviderProfile() {
  const { profile: p, listings, reviews, stats, categories } = useLoaderData<typeof loader>();
  const { user } = useRoot();
  return (
    <div className="wrap section-tight theme-services">
      <div className="stack stack-xl">
        <header className="stack stack-l">
          <Link className="back" to="/services"><Icon name="arrow-left" size={16} />All services</Link>
          <div className="row top nowrap-row">
            <Avatar name={p.display_name} image={p.avatar_key} large />
            <div className="stack stack-s grow">
              <h1>{p.display_name}</h1>
              <div className="row">
                {p.online === 1 && <Badge tone="green">Online now</Badge>}
                <Badge tone="blue" dot={false}>Approved by SoConvenient</Badge>
                <RatingLine rating={stats.rating} count={stats.review_count} />
              </div>
              <span className="muted small">{p.type === "company" ? "Company" : "Independent provider"} · {p.uk_wide === 1 ? "Covers the whole UK" : p.areas.length ? `Covers ${p.areas.join(", ")}` : "Service area not set"} · {stats.completed} completed {stats.completed === 1 ? "booking" : "bookings"}</span>
            </div>
          </div>
          {p.bio && <p className="lede" style={{ whiteSpace: "pre-wrap" }}>{p.bio}</p>}
          {categories.length > 0 && (
            <div className="stack stack-s">
              <span className="eyebrow">Approved for</span>
              <div className="chips">{categories.map((c) => <span key={c.name} className="chip" style={{ cursor: "default" }}>{c.regulated === 1 && <Icon name="shield" size={16} />}{c.name}{c.expires_at ? <span className="muted small"> · evidence valid to {fmtDate(c.expires_at)}</span> : null}</span>)}</div>
            </div>
          )}
        </header>

        <section className="stack stack-l">
          <h2>Services</h2>
          {listings.length > 0 ? <div className="grid cols-3">{listings.map((l) => <ListingCard key={l.id} l={l} />)}</div>
            : <Empty icon="briefcase" title="No services published right now">This provider doesn't have any services available to book at the moment.</Empty>}
        </section>

        <section className="stack stack-l">
          <h2>Reviews</h2>
          {reviews.length === 0 ? <p className="muted">No reviews yet. Reviews can only be left by customers after a completed booking.</p> : (
            <div className="grid cols-2">
              {reviews.map((r) => (
                <div key={r.id} className="card stack stack-s">
                  <div className="row between"><span className="row row-s"><Stars value={r.rating} /><b>{r.author}</b></span><span className="small muted">{fmtDate(r.created_at)}</span></div>
                  {r.listing_title && <span className="small muted">{r.listing_title}</span>}
                  {r.body && <p className="soft" style={{ whiteSpace: "pre-wrap" }}>{r.body}</p>}
                  {user && (
                    <div><ActionButton action="review.report" body={{ review_id: r.id }} className="link small" title="Report this review" confirm="Tell our moderators what's wrong with this review." confirmLabel="Send report" success="Reported to our moderators."
                      ask={[{ name: "reason", label: "Reason", type: "textarea", required: true }]}>Report</ActionButton></div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
