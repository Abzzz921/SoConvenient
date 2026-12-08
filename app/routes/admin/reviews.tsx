import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { staffListReviews } from "~/.server/admin";
import { can } from "~/.server/core";
import { pageParam, param, q, staffCtx } from "~/.server/load";
import { Stars } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { ActionButton, Badge, Empty, FilterTabs, Notice, PageHead, Pager, StatusBadge, type AskField } from "~/components/ui";
import { fmtShort } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "reviews");
  const url = new URL(args.request.url);
  const filter = param(url, "filter");
  const list = await q(staffListReviews(ctx, { filter, page: pageParam(url) }));
  return { ...list, filter, canBookings: can(ctx.user, "bookings.view") };
}

export const meta = () => pageTitle("Reviews");

const REASON: AskField = { name: "reason", label: "Reason", type: "textarea", required: true, hint: "Recorded in the audit log." };

export default function AdminReviews() {
  const d = useLoaderData<typeof loader>();
  const reportedQueue = d.filter === "reported";
  return (
    <div className="stack stack-l">
      <PageHead title="Reviews" sub="Reported reviews are listed first." />
      <FilterTabs param="filter" options={[
        { value: "", label: "All" },
        { value: "reported", label: "Reported, awaiting decision" },
        { value: "hidden", label: "Hidden" },
      ]} />
      {d.items.length === 0 ? (
        reportedQueue ? <Empty title="No reported reviews waiting" />
          : d.filter === "hidden" ? <Empty title="No hidden reviews" />
          : <Empty title="No reviews yet" />
      ) : (
        <div className="panel rows">
          {d.items.map((r) => (
            <article key={r.id} className="stack" style={{ padding: "16px 18px" }}>
              <div className="stack stack-s">
                <div className="row row-s">
                  <Stars value={r.rating} />
                  <StatusBadge status={r.status} />
                  {r.reported_at != null && (r.handled ? <Badge>Report reviewed</Badge> : <Badge tone="red">Reported</Badge>)}
                </div>
                <div className="small muted">
                  {r.customer} reviewed <span className="strong soft">{r.provider}</span> · {fmtShort(r.created_at)} · booking{" "}
                  {d.canBookings ? <Link className="link" to={`/admin/bookings/${r.booking_id}`}>{r.ref}</Link> : r.ref}
                </div>
              </div>
              {r.body ? <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{r.body}</p> : <p className="muted small">Rating only, no written review.</p>}
              {r.reported_at != null && (
                <Notice tone="warn" icon="flag">
                  <span className="strong">Reported {fmtShort(r.reported_at)}</span>
                  {r.report_reason && <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{r.report_reason}</div>}
                </Notice>
              )}
              <div className="row row-s">
                {r.status === "published" ? (
                  <ActionButton action="admin.review.moderate" body={{ id: r.id, action: "hide" }} ask={[REASON]} className="btn btn-danger btn-s" title="Hide review"
                    confirm="The review is removed from the provider's public profile and rating." success="Review hidden">Hide review</ActionButton>
                ) : (
                  <ActionButton action="admin.review.moderate" body={{ id: r.id, action: "publish" }} ask={[REASON]} className="btn btn-secondary btn-s" title="Publish review"
                    confirm="The review becomes visible on the provider's public profile again." success="Review published">Publish again</ActionButton>
                )}
                {r.reported_at != null && !r.handled && (
                  <ActionButton action="admin.review.moderate" body={{ id: r.id, action: "dismiss" }} ask={[REASON]} className="btn btn-secondary btn-s" title="Dismiss report"
                    confirm="The review stays as it is and leaves this queue." success="Report dismissed">Dismiss report</ActionButton>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
      <Pager page={d.page} hasMore={d.hasMore} />
    </div>
  );
}
