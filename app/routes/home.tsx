import { Form, Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { listCategories } from "~/.server/providers";
import { listStores } from "~/.server/retail";
import { DoorstepArt } from "~/components/art";
import { CategoryIcon, Icon } from "~/components/icons";
import { useRoot } from "~/components/shell";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const [categories, stores] = await Promise.all([listCategories(ctx.db, "service"), listStores(ctx)]);
  const top = categories.filter((c) => !c.parent_id);
  return {
    categories: top.map((c) => ({ slug: c.slug, name: c.name, icon: c.icon })),
    stores: stores.branches.map((b) => ({ slug: b.slug, name: b.name, retailer: b.retailer, kind: b.kind })),
    coverage: stores.coverage,
  };
}

export default function Home() {
  const { categories, stores, coverage } = useLoaderData<typeof loader>();
  const { servicesOpen, retailOpen } = useRoot();
  return (
    <>
      <section className="wrap hero">
        <div className="stack stack-l">
          <div className="stack">
            <h1 className="display">Whatever needs doing, done.</h1>
            <p className="lede">Book a local professional for the job, or have your shopping bought in store and delivered to your door.</p>
          </div>
          <Form action="/search" method="get" role="search" className="hero-search">
            <label className="hs-field">
              <Icon name="search" size={20} />
              <span className="sr-only">What do you need?</span>
              <input type="search" name="q" placeholder="Plumber, cleaner, milk…" maxLength={80} />
            </label>
            <span className="hs-div" aria-hidden="true" />
            <label className="hs-field hs-pc">
              <Icon name="pin" size={20} />
              <span className="sr-only">Postcode</span>
              <input name="postcode" placeholder="Postcode" autoComplete="postal-code" maxLength={10} />
            </label>
            <button className="btn">Search</button>
          </Form>
          {(!servicesOpen || !retailOpen) && (
            <p className="small muted">
              {!servicesOpen && !retailOpen ? "Bookings and orders haven't opened yet." : !servicesOpen ? "Service bookings haven't opened yet. Shopping is available." : "Shopping orders haven't opened yet. Service bookings are available."}
            </p>
          )}
        </div>
        <div className="hero-art"><DoorstepArt /></div>
      </section>

      <section className="wrap section-tight">
        <div className="home-cols">
          <div className="stack">
            <div className="sec-head">
              <h2>Services</h2>
              <Link className="link" to="/book">Match me with a provider</Link>
            </div>
            <div className="catlist">
              {categories.map((c) => (
                <Link key={c.slug} className="cat" to={`/services/${c.slug}`}>
                  <span className="ico"><CategoryIcon name={c.icon} /></span>
                  <span className="grow">{c.name}</span>
                </Link>
              ))}
            </div>
          </div>
          <div className="stack stack-xl">
            <div className="stack">
              <div className="sec-head">
                <h2>Shopping</h2>
                <Link className="link" to="/shop">All stores</Link>
              </div>
              {stores.length > 0 ? (
                <div>
                  {stores.map((s) => (
                    <Link key={s.slug} className="cat" to={`/shop/${s.slug}`}>
                      <span className="ico"><Icon name={s.kind === "grocery" ? "basket" : "store"} /></span>
                      <span className="grow">{s.name}<small>{s.kind === "grocery" ? "Groceries" : "General retail"}</small></span>
                    </Link>
                  ))}
                </div>
              ) : <p className="soft">No stores are open for orders yet.</p>}
              <p className="small muted">{coverage.length > 0 ? `A shopper buys your order in store and delivers it. Currently delivering to ${coverage.join(", ")}.` : "A shopper buys your order in store and delivers it. Delivery areas haven't been published yet."}</p>
            </div>
            <div className="stack stack-s">
              <h3>Something else?</h3>
              <p className="soft">Describe what you need and we'll tell you whether we can help.</p>
              <div><Link className="link" to="/request">Request anything</Link></div>
            </div>
          </div>
        </div>
      </section>

      <section className="wrap section">
        <div className="stack stack-l">
          <div className="points">
            <div><h3>The price comes first</h3><p className="soft">Providers set their own prices and you see the full amount before you pay. There is no booking fee.</p></div>
            <div><h3>Shopping at shelf price plus a markup</h3><p className="soft">Items cost the store's shelf price plus our markup, with one delivery fee per order shown at checkout.</p></div>
            <div><h3>Nothing changes without you</h3><p className="soft">Quotes, price changes and replacement items only go ahead once you approve them.</p></div>
          </div>
          <div><Link className="link" to="/about">How pricing works</Link></div>
        </div>
      </section>

      <section className="wrap">
        <div className="band row between">
          <div className="stack stack-s">
            <h2>Work with SoConvenient</h2>
            <p className="soft">Offer your services, or shop and deliver for people nearby. Applying is free.</p>
          </div>
          <div className="row">
            <Link className="btn btn-secondary" to="/become-a-provider">Become a provider</Link>
            <Link className="btn btn-secondary" to="/drive">Shop and deliver</Link>
          </div>
        </div>
      </section>
    </>
  );
}
