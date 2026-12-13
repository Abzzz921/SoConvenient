import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listCustomerBookings } from "~/.server/bookings";
import { q, userCtx } from "~/.server/load";
import { listCustomerOrders } from "~/.server/orders";
import { emailConfigured } from "~/.server/settings";
import { Icon } from "~/components/icons";
import { pageTitle, useRoot } from "~/components/shell";
import { ActionButton, Empty, Notice, PageHead, Panel, StatusBadge } from "~/components/ui";
import { BOOKING_STATUS, ORDER_STATUS, bookingKind, fmtShort, fmtSlot, gbp } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  const [bookings, orders] = await Promise.all([q(listCustomerBookings(ctx, { page: 1 })), q(listCustomerOrders(ctx, { page: 1 }))]);
  return { bookings: bookings.items.slice(0, 4), orders: orders.items.slice(0, 4), emailAvailable: emailConfigured(ctx.env) };
}

export const meta = () => pageTitle("Your account");

export default function AccountHome() {
  const { bookings, orders, emailAvailable } = useLoaderData<typeof loader>();
  const { user } = useRoot();
  return (
    <div className="stack stack-l">
      <PageHead title="Your account" sub={user ? `${user.name} · ${user.email}` : undefined} actions={<><Link className="btn" to="/book">Book a service</Link><Link className="btn btn-secondary" to="/shop">Shop</Link></>} />
      {user && !user.emailVerified && (
        <Notice tone="warn" icon="mail">
          <div className="row between">
            <span>Your email address hasn't been confirmed yet.{emailAvailable ? "" : " Confirmation emails aren't available at the moment."}</span>
            {emailAvailable && <ActionButton action="auth.resendVerification" className="btn btn-secondary btn-s" success="Confirmation email sent.">Send confirmation email</ActionButton>}
          </div>
        </Notice>
      )}
      <Panel title="Recent bookings" actions={<Link className="link small" to="/account/bookings">View all</Link>} flush>
        {bookings.length === 0 ? <div className="panel-body"><Empty title="No bookings yet" /></div> : (
          <div className="rows">
            {bookings.map((b) => (
              <Link key={b.id} className="rowlink" to={`/account/bookings/${b.id}`}>
                <div className="grow"><div className="strong">{b.category}</div><div className="small muted">{b.ref} · {bookingKind(b)} · {b.timing === "asap" && b.total_pence == null ? "As soon as possible" : fmtShort(b.start_at)}</div></div>
                <StatusBadge status={b.status} labels={BOOKING_STATUS} /><Icon name="chevron-right" size={18} className="chev" />
              </Link>
            ))}
          </div>
        )}
      </Panel>
      <Panel title="Recent orders" actions={<Link className="link small" to="/account/orders">View all</Link>} flush>
        {orders.length === 0 ? <div className="panel-body"><Empty title="No orders yet" /></div> : (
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
      <section className="stack stack-s">
        <h2>Work with SoConvenient</h2>
        <div>
          <Link className="cat" to="/provider"><span className="grow">{user?.provider ? "Provider portal" : "Offer your services"}<small>{user?.provider ? "Manage jobs, listings and earnings." : "Apply to take bookings from customers."}</small></span><Icon name="chevron-right" size={18} className="muted" /></Link>
          <Link className="cat" to="/driver"><span className="grow">{user?.driver ? "Shopper and driver portal" : "Shop and deliver"}<small>{user?.driver ? "See your orders and availability." : "Apply to shop and deliver orders near you."}</small></span><Icon name="chevron-right" size={18} className="muted" /></Link>
        </div>
      </section>
    </div>
  );
}
