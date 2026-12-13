import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listCustomerBookings } from "~/.server/bookings";
import { pageParam, q, userCtx } from "~/.server/load";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { Empty, PageHead, Pager, StatusBadge } from "~/components/ui";
import { BOOKING_STATUS, bookingKind, fmtShort, gbp } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  return q(listCustomerBookings(ctx, { page: pageParam(new URL(args.request.url)) }));
}

export const meta = () => pageTitle("Your bookings");

export default function Bookings() {
  const { items, page, hasMore } = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l">
      <PageHead title="Bookings" actions={<Link className="btn" to="/book">Book a service</Link>} />
      {items.length === 0 ? <Empty title="No bookings yet">Service requests and bookings appear here with their status.</Empty> : (
        <div className="panel"><div className="rows">
          {items.map((b) => (
            <Link key={b.id} className="rowlink" to={`/account/bookings/${b.id}`}>
              <div className="grow"><div className="strong">{b.category}</div><div className="small muted">{b.ref} · {bookingKind(b)} · {b.timing === "asap" && b.total_pence == null ? "As soon as possible" : fmtShort(b.start_at)}{b.quotes > 0 && b.status === "quoted" ? ` · ${b.quotes} ${b.quotes === 1 ? "quote" : "quotes"}` : ""}{b.total_pence != null ? ` · ${gbp(b.total_pence)}` : ""}</div></div>
              <StatusBadge status={b.status} labels={BOOKING_STATUS} /><Icon name="chevron-right" size={18} className="chev" />
            </Link>
          ))}
        </div></div>
      )}
      <Pager page={page} hasMore={hasMore} />
    </div>
  );
}
