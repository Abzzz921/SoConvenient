import { Link, redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { q, userCtx } from "~/.server/load";
import { getPublicProvider } from "~/.server/providers";
import { Stars } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { ActionButton, Empty, PageHead, Panel, Stat } from "~/components/ui";
import { fmtDate } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  if (ctx.user.provider !== "approved") throw redirect("/provider");
  // The same read model customers see on the public profile: published reviews only.
  const pub = await q(getPublicProvider(ctx, ctx.user.id));
  if (!pub) throw redirect("/provider");
  return { providerId: ctx.user.id, reviews: pub.reviews, stats: pub.stats };
}

export const meta = () => pageTitle("Reviews");

export default function ProviderReviews() {
  const { providerId, reviews, stats } = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l theme-services">
      <PageHead title="Reviews" sub="What customers wrote after completed bookings. Only the customer of a completed booking can leave a review, once."
        actions={<Link className="btn btn-secondary btn-s" to={`/pro/${providerId}`}>View public profile</Link>} />
      {stats.review_count === 0 ? (
        <Empty icon="star" title="No reviews yet">Customers can review you after a booking is completed. Their reviews will show here and on your public profile.</Empty>
      ) : (
        <>
          <div className="grid cols-3">
            <Stat value={stats.rating != null ? stats.rating.toFixed(1) : "—"} label="Average rating out of 5" />
            <Stat value={stats.review_count} label={stats.review_count === 1 ? "Published review" : "Published reviews"} />
            <Stat value={stats.completed} label={stats.completed === 1 ? "Completed job" : "Completed jobs"} />
          </div>
          <Panel title={stats.review_count > reviews.length ? `Latest ${reviews.length} reviews` : "All reviews"} flush>
            <ul className="rows">
              {reviews.map((r) => (
                <li key={r.id} className="stack stack-s" style={{ padding: "16px 20px" }}>
                  <div className="row between">
                    <Stars value={r.rating} />
                    <span className="small muted">{fmtDate(r.created_at)}</span>
                  </div>
                  {r.body ? <p style={{ whiteSpace: "pre-wrap" }}>{r.body}</p> : <p className="muted small">No written comment.</p>}
                  <div className="row between">
                    <span className="small muted">{r.author}{r.listing_title ? ` · ${r.listing_title}` : ""}</span>
                    <ActionButton action="review.report" body={{ review_id: r.id }} className="btn btn-ghost btn-s" title="Report this review" confirmLabel="Send report" success="Reported. SoConvenient will review it."
                      confirm="Tell us what's wrong with this review. It stays published while SoConvenient looks into it."
                      ask={[{ name: "reason", label: "Reason", type: "textarea", required: true }]}>Report</ActionButton>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        </>
      )}
    </div>
  );
}
