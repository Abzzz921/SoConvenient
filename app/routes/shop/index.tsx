import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { listStores } from "~/.server/retail";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { KIND_LABEL, todayHours } from "~/components/shop";
import { Badge, Empty, Notice } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  return listStores(await ctxOf(args));
}

export const meta = () => pageTitle("Shop and delivery", "Choose a local store, fill your basket and have a personal shopper buy and deliver it.");

export default function Shop() {
  const { branches, coverage, paused, now } = useLoaderData<typeof loader>();
  const anyOpen = branches.some((b) => b.checkoutOpen);
  return (
    <div className="wrap section-tight theme-shop">
      <div className="stack stack-xl">
        <header className="stack">
          <span className="eyebrow">Shopping and delivery</span>
          <h1>Your shopping, bought in store and brought to you</h1>
          <p className="lede">Pick one store per order. A personal shopper buys your list and delivers in the window you choose.</p>
          {paused ? <Notice tone="warn">Shopping orders are paused at the moment. You can still browse.</Notice>
            : branches.length > 0 && !anyOpen ? <Notice icon="info">Shopping checkout hasn't opened yet. You can browse stores and build a basket now.</Notice> : null}
          <p className="small muted row row-s"><Icon name="pin" size={16} />{coverage.length > 0 ? `We deliver to postcodes starting ${coverage.join(", ")}.` : "Delivery areas haven't been published yet."}</p>
        </header>

        {branches.length === 0 ? (
          <Empty icon="store" title="No stores are available yet" action={<Link className="btn" to="/request">Request a product</Link>}>
            Stores appear here once our team has published them. If there's something specific you need, send us a request.
          </Empty>
        ) : (
          <div className="grid cols-3">
            {branches.map((b) => (
              <Link key={b.id} className="lcard" to={`/shop/${b.slug}`}>
                <div className="row between">
                  <span className="cat" style={{ padding: 0, border: 0, background: "none" }}><span className="ico"><Icon name={b.kind === "grocery" ? "basket" : "store"} size={22} /></span></span>
                  {b.checkoutOpen ? <Badge tone="green">Ordering open</Badge> : <Badge>Browse only</Badge>}
                </div>
                <div className="stack stack-s grow">
                  <h3>{b.name}</h3>
                  <span className="small muted">{KIND_LABEL[b.kind]} · {b.address}, {b.postcode}</span>
                </div>
                <div className="row between small"><span className="muted">{todayHours(b.hours, now)}</span><span className="strong">{b.product_count} {b.product_count === 1 ? "product" : "products"}</span></div>
              </Link>
            ))}
          </div>
        )}

        <section className="stack stack-l">
          <h2>How it works</h2>
          <div className="steps-3">
            <div className="step"><h3>Fill a basket</h3><p className="soft">Each order is shopped at one store, so every store has its own basket.</p></div>
            <div className="step"><h3>Choose a delivery window</h3><p className="soft">Pay securely at checkout. You'll see the item total and one delivery fee before you pay.</p></div>
            <div className="step"><h3>Stay in control</h3><p className="soft">If something's unavailable your shopper asks before replacing it. Anything not bought is refunded.</p></div>
          </div>
          <p className="small muted">SoConvenient is an independent shopping and delivery service. Store names identify where your shopper buys your items; they don't indicate a partnership with or endorsement by the retailer.</p>
        </section>
      </div>
    </div>
  );
}
