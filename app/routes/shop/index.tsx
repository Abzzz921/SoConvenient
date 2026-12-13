import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { areaOf, ctxOf } from "~/.server/load";
import { listStores } from "~/.server/retail";
import { Photo } from "~/components/art";
import { pageTitle } from "~/components/shell";
import { KIND_LABEL, todayHours } from "~/components/shop";
import { Badge, Empty, Notice } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  return { ...(await listStores(await ctxOf(args))), area: areaOf(args.request) };
}

export const meta = () => pageTitle("Shop and delivery", "Choose a local store, fill your basket and have a personal shopper buy and deliver it.");

export default function Shop() {
  const { branches, coverage, paused, now, area } = useLoaderData<typeof loader>();
  const anyOpen = branches.some((b) => b.checkoutOpen);
  const outward = area?.split(" ")[0];
  const groups = (["grocery", "general"] as const).map((k) => ({ kind: k, items: branches.filter((b) => b.kind === k) })).filter((g) => g.items.length > 0);
  return (
    <div className="wrap section-tight">
      <div className="stack stack-xl">
        <header className="stack">
          <div className="cat-hero on-dark">
            <Photo slug="shopping" sizes="(min-width: 1200px) 1112px, 92vw" eager />
            <div className="stack stack-s"><h1>Shopping, delivered.</h1><p className="lede">Groceries and everyday retail. A shopper buys your order in store and brings it to your door in the window you pick.</p></div>
          </div>
          {coverage.length > 0 && outward && <p className={coverage.includes(outward) ? "strong" : "soft"}>{coverage.includes(outward) ? `We deliver to ${area}.` : `We don't deliver to ${outward} yet. You can still browse.`}</p>}
          {paused ? <Notice tone="warn">Shopping orders are paused at the moment. You can still browse.</Notice>
            : branches.length > 0 && !anyOpen ? <Notice icon="info">Shopping checkout hasn't opened yet. You can browse stores and build a basket now.</Notice> : null}
        </header>

        <div className="home-cols">
          <section className="stack">
            <div className="sec-head"><h2>Stores</h2><span className="small muted">{coverage.length > 0 ? `Delivering to ${coverage.join(", ")}` : "Delivery areas haven't been published yet"}</span></div>
            {branches.length === 0 ? (
              <Empty title="No stores are available yet" action={<Link className="link" to="/request">Request a product</Link>}>
                Stores appear here once our team has published them.
              </Empty>
            ) : (
              groups.map((g) => (
                <div key={g.kind} className="stack stack-s">
                  {groups.length > 1 && <h3 className="small muted" style={{ fontWeight: 600, marginTop: 8 }}>{KIND_LABEL[g.kind]}</h3>}
                  <div>
                    {g.items.map((b) => (
                      <Link key={b.id} className="cat" to={`/shop/${b.slug}`}>
                        <span className="grow">{b.name}<small>{KIND_LABEL[b.kind]} · {b.address}, {b.postcode}</small><small>{todayHours(b.hours, now)} · {b.product_count} {b.product_count === 1 ? "product" : "products"}</small></span>
                        {b.checkoutOpen ? <Badge tone="green">Ordering open</Badge> : <Badge>Browse only</Badge>}
                      </Link>
                    ))}
                  </div>
                </div>
              ))
            )}
          </section>

          <section className="stack">
            <div className="sec-head"><h2>How it works</h2></div>
            <p className="soft">Each order is shopped at one store, so every store has its own basket.</p>
            <p className="soft">You see the item total and one delivery fee before you pay.</p>
            <p className="soft">If something's unavailable your shopper asks before replacing it. Anything not bought is refunded.</p>
            <div><Link className="link" to="/about">How pricing works</Link></div>
            <p className="small muted">SoConvenient is an independent shopping and delivery service. Store names identify where your shopper buys your items; they don't indicate a partnership with or endorsement by the retailer.</p>
          </section>
        </div>
      </div>
    </div>
  );
}
