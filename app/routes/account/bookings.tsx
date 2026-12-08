import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listCustomerBookings } from "~/.server/bookings";
import { pageParam, q, userCtx } from "~/.server/load";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { Empty, PageHead, Pager, StatusBadge } from "~/components/ui";
import { BOOKING_STATUS, fmtShort, gbp } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  return q(listCustomerBookings(ctx, { page: pageParam(new URL(args.request.url)) }));
}

export const meta = () => pageTitle("Your bookings");

export default function Bookings() {
  const { items, page, hasMore } = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l">
      <PageHead title="Bookings" actions={<Link className="btn btn-cobalt" to="/services">Book a service</Link>} />
      {items.length === 0 ? <Empty icon="calendar" title="No bookings yet" action={<Link className="btn btn-secondary" to="/services">Browse services</Link>}>Service requests and bookings appear here with their live status.</Empty> : (
        <div className="panel"><div className="rows">
          {items.map((b) => (
            <Link key={b.id} className="rowlink" to={`/account/bookings/${b.id}`}>
              <div className="grow"><div className="strong">{b.title ?? b.category}</div><div className="small muted">{b.ref} · {b.timing === "asap" && !b.provider ? "ASAP" : fmtShort(b.start_at)}{b.provider ? ` · ${b.provider}` : ""}{b.total_pence != null ? ` · ${gbp(b.total_pence)}` : ""}</div></div>
              <StatusBadge status={b.status} labels={BOOKING_STATUS} /><Icon name="chevron-right" size={18} className="chev" />
            </Link>
          ))}
        </div></div>
      )}
      <Pager page={page} hasMore={hasMore} />
    </div>
  );
}
