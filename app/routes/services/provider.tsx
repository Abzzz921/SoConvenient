import { Link, data, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { getPublicProvider } from "~/.server/providers";
import { Avatar, ListingCard, RatingLine, ReviewRow } from "~/components/cards";
import { Icon } from "~/components/icons";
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
    <div className="wrap section-tight">
      <div className="stack stack-xl">
        <header className="stack">
          <Link className="back" to="/services"><Icon name="arrow-left" size={16} />All services</Link>
          <div className="row top nowrap-row">
            <Avatar name={p.display_name} image={p.avatar_key} large />
            <div className="stack stack-s grow">
              <h1>{p.display_name}</h1>
              <div className="row">
                <RatingLine rating={stats.rating} count={stats.review_count} />
                {p.online === 1 && <Badge tone="green">Online now</Badge>}
              </div>
              <span className="muted small">{p.type === "company" ? "Company" : "Independent provider"} · {p.uk_wide === 1 ? "Covers the whole UK" : p.areas.length ? `Covers ${p.areas.join(", ")}` : "Service area not set"} · {stats.completed} completed {stats.completed === 1 ? "booking" : "bookings"}</span>
            </div>
          </div>
          {p.bio && <p className="soft" style={{ whiteSpace: "pre-wrap", maxWidth: "68ch" }}>{p.bio}</p>}
          {categories.length > 0 && (
            <p className="small"><span className="muted">Approved for </span>{categories.map((c, i) => <span key={c.name}>{i > 0 ? ", " : ""}{c.name}{c.expires_at ? <span className="muted"> (evidence valid to {fmtDate(c.expires_at)})</span> : null}</span>)}</p>
          )}
        </header>

        <section className="stack stack-l">
          <div className="sec-head"><h2>Services</h2></div>
          {listings.length > 0 ? <div className="lrows">{listings.map((l) => <ListingCard key={l.id} l={l} />)}</div>
            : <Empty title="No services published">This provider has no services available to book at the moment.</Empty>}
        </section>

        <section className="stack stack-s">
          <div className="sec-head"><h2>Reviews</h2></div>
          {reviews.length === 0 ? <p className="muted">No reviews yet. Reviews can only be left by customers after a completed booking.</p> : (
            <ul className="rows">
              {reviews.map((r) => (
                <ReviewRow key={r.id} r={r}>
                  {user && (
                    <div><ActionButton action="review.report" body={{ review_id: r.id }} className="link small" title="Report this review" confirm="Tell our moderators what's wrong with this review." confirmLabel="Send report" success="Reported to our moderators."
                      ask={[{ name: "reason", label: "Reason", type: "textarea", required: true }]}>Report</ActionButton></div>
                  )}
                </ReviewRow>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
