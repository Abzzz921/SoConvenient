import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listCustomerBookings } from "~/.server/bookings";
import { q, userCtx } from "~/.server/load";
import { listCustomerOrders } from "~/.server/orders";
import { emailConfigured } from "~/.server/settings";
import { Icon } from "~/components/icons";
import { pageTitle, useRoot } from "~/components/shell";
import { ActionButton, Empty, Notice, PageHead, Panel, StatusBadge } from "~/components/ui";
import { BOOKING_STATUS, ORDER_STATUS, fmtShort, fmtSlot, gbp } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  const [bookings, orders] = await Promise.all([q(listCustomerBookings(ctx, { page: 1 })), q(listCustomerOrders(ctx, { page: 1 }))]);
  return { bookings: bookings.items.slice(0, 4), orders: orders.items.slice(0, 4), emailAvailable: emailConfigured(ctx.env) };
}

export const meta = () => pageTitle("Your account");

export default function AccountHome() {
  const { bookings, orders, emailAvailable } = useLoaderData<typeof loader>();
  const { user } = useRoot();
  const first = user?.name.split(" ")[0] ?? "";
  return (
    <div className="stack stack-l">
      <PageHead title={`Hello, ${first}`} sub={user?.email} actions={<><Link className="btn btn-cobalt" to="/services">Book a service</Link><Link className="btn btn-tangerine" to="/shop">Shop</Link></>} />
      {user && !user.emailVerified && (
        <Notice tone="warn" icon="mail">
          <div className="row between">
            <span>Your email address hasn't been confirmed yet.{emailAvailable ? "" : " Confirmation emails aren't available at the moment."}</span>
            {emailAvailable && <ActionButton action="auth.resendVerification" className="btn btn-secondary btn-s" success="Confirmation email sent.">Send confirmation email</ActionButton>}
          </div>
        </Notice>
      )}
      <Panel title="Recent bookings" actions={<Link className="link small" to="/account/bookings">View all</Link>} flush>
        {bookings.length === 0 ? <div className="panel-body"><Empty icon="calendar" title="No bookings yet" action={<Link className="btn btn-secondary" to="/services">Browse services</Link>}>When you request a service it appears here.</Empty></div> : (
          <div className="rows">
            {bookings.map((b) => (
              <Link key={b.id} className="rowlink" to={`/account/bookings/${b.id}`}>
                <div className="grow"><div className="strong">{b.title ?? b.category}</div><div className="small muted">{b.ref} · {b.timing === "asap" ? "ASAP" : fmtShort(b.start_at)}{b.provider ? ` · ${b.provider}` : ""}</div></div>
                <StatusBadge status={b.status} labels={BOOKING_STATUS} /><Icon name="chevron-right" size={18} className="chev" />
              </Link>
            ))}
          </div>
        )}
      </Panel>
      <Panel title="Recent orders" actions={<Link className="link small" to="/account/orders">View all</Link>} flush>
        {orders.length === 0 ? <div className="panel-body"><Empty icon="bag" title="No orders yet" action={<Link className="btn btn-secondary" to="/shop">Browse stores</Link>}>Shopping orders you place appear here.</Empty></div> : (
          <div className="rows">
            {orders.map((o) => (
              <Link key={o.id} className="rowlink" to={`/account/orders/${o.id}`}>
                <div className="grow"><div className="strong">{o.branch}</div><div className="small muted">{o.ref} · {fmtSlot(o.slot_date, o.slot_start_min, o.slot_end_min)} · {gbp(o.total_pence)}</div></div>
                <StatusBadge status={o.status} labels={ORDER_STATUS} /><Icon name="chevron-right" size={18} className="chev" />
              </Link>
            ))}
          </div>
        )}
      </Panel>
      <div className="grid cols-2">
        <Link className="card card-link stack stack-s" to="/provider"><Icon name="briefcase" /><h3>{user?.provider ? "Provider portal" : "Offer your services"}</h3><p className="small muted">{user?.provider ? "Manage jobs, listings and earnings." : "Apply to take bookings from customers across the UK."}</p></Link>
        <Link className="card card-link stack stack-s" to="/driver"><Icon name="van" /><h3>{user?.driver ? "Shopper & driver portal" : "Shop and deliver"}</h3><p className="small muted">{user?.driver ? "See your orders and availability." : "Apply to shop and deliver orders near you."}</p></Link>
      </div>
    </div>
  );
}
