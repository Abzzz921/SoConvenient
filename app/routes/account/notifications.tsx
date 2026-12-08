import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listNotifications } from "~/.server/comms";
import { pageParam, q, userCtx } from "~/.server/load";
import { pageTitle } from "~/components/shell";
import { ActionButton, Empty, PageHead, Pager, api } from "~/components/ui";
import { ago } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  return q(listNotifications(ctx, { page: pageParam(new URL(args.request.url)) }));
}

export const meta = () => pageTitle("Notifications");

export default function Notifications() {
  const { items, page, hasMore, now } = useLoaderData<typeof loader>();
  const unread = items.some((n) => !n.read_at);
  return (
    <div className="stack stack-l">
      <PageHead title="Notifications" actions={unread ? <ActionButton action="notifications.read" body={{ id: "" }} className="btn btn-secondary btn-s">Mark all as read</ActionButton> : undefined} />
      {items.length === 0 ? <Empty icon="bell" title="Nothing yet">Updates about your bookings, orders and messages appear here.</Empty> : (
        <div className="panel"><div className="rows">
          {items.map((n) => {
            const inner = (
              <>
                <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", background: n.read_at ? "transparent" : "var(--tangerine)", flex: "none" }} />
                <div className="grow"><div className={n.read_at ? "" : "strong"}>{n.title}</div>{n.body && <div className="small muted">{n.body}</div>}<div className="tiny muted">{ago(n.created_at, now)}</div></div>
              </>
            );
            return n.link
              ? <Link key={n.id} className="rowlink" to={n.link} onClick={() => { if (!n.read_at) void api("notifications.read", { id: n.id }); }}>{inner}</Link>
              : <div key={n.id} className="rowlink" style={{ cursor: "default" }}>{inner}</div>;
          })}
        </div></div>
      )}
      <Pager page={page} hasMore={hasMore} />
    </div>
  );
}
