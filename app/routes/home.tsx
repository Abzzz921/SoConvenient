import type { CSSProperties } from "react";
import { Form, Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { listCategories } from "~/.server/providers";
import { listStores } from "~/.server/retail";
import { CategoryIcon, Icon, type IconName } from "~/components/icons";
import { useRoot } from "~/components/shell";
import { Notice } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const [categories, stores] = await Promise.all([listCategories(ctx.db, "service"), listStores(ctx)]);
  const top = categories.filter((c) => !c.parent_id);
  return {
    categories: top.map((c) => ({ slug: c.slug, name: c.name, icon: c.icon, children: categories.filter((x) => x.parent_id === c.id).length })),
    stores: stores.branches.map((b) => ({ slug: b.slug, name: b.name, retailer: b.retailer, kind: b.kind, products: b.product_count })),
    coverage: stores.coverage,
  };
}

const TILES: { tone: string; icon: IconName; big?: boolean }[] = [
  { tone: "t-cobalt", icon: "wrench", big: true },
  { tone: "t-butter", icon: "sparkle" },
  { tone: "t-line", icon: "scissors" },
  { tone: "t-tangerine-wash", icon: "paw" },
  { tone: "t-ink", icon: "bolt" },
  { tone: "t-wash", icon: "leaf" },
  { tone: "t-tangerine", icon: "basket", big: true },
  { tone: "t-cobalt-wash", icon: "laptop" },
  { tone: "t-butter", icon: "van" },
  { tone: "t-line", icon: "heart" },
];

export default function Home() {
  const { categories, stores, coverage } = useLoaderData<typeof loader>();
  const { servicesOpen, retailOpen } = useRoot();
  return (
    <>
      <section className="wrap hero">
        <div className="stack stack-l">
          <div className="stack">
            <h1 className="display rise">Whatever needs doing, <span style={{ color: "var(--cobalt)" }}>done.</span></h1>
            <p className="lede rise" style={{ "--i": 1 } as CSSProperties}>Book an approved local provider for almost any job, anywhere in the UK — or have your shopping bought in store and brought to your door.</p>
          </div>
          <Form action="/search" method="get" role="search" className="hero-search rise" style={{ "--i": 2 } as CSSProperties}>
            <label className="hs-field">
              <Icon name="search" />
              <span className="sr-only">What do you need?</span>
              <input type="search" name="q" placeholder="What do you need? Try “cleaner” or “plumber”" maxLength={80} />
            </label>
            <span className="hs-div" aria-hidden="true" />
            <label className="hs-field hs-pc">
              <Icon name="pin" />
              <span className="sr-only">Postcode</span>
              <input name="postcode" placeholder="Postcode" autoComplete="postal-code" maxLength={10} />
            </label>
            <button className="btn btn-l">Search</button>
          </Form>
          <div className="row rise" style={{ "--i": 3 } as CSSProperties}>
            <Link className="chip" to="/services"><Icon name="wrench" size={16} />Browse services</Link>
            <Link className="chip" to="/shop"><Icon name="bag" size={16} />Shop local stores</Link>
            <Link className="chip" to="/request"><Icon name="sparkle" size={16} />Request anything</Link>
          </div>
          {(!servicesOpen || !retailOpen) && (
            <Notice icon="info">
              {!servicesOpen && !retailOpen ? "SoConvenient hasn't opened for bookings or orders yet." : !servicesOpen ? "Service bookings haven't opened yet — shopping and delivery is available." : "Shopping checkout hasn't opened yet — service bookings are available."}
              {" "}You can browse, create an account and apply to work with us today.
            </Notice>
          )}
        </div>
        <div className="mosaic" aria-hidden="true">
          {TILES.map((t, i) => (
            <div key={i} className={`tile pop ${t.tone}`} style={{ "--i": i, ...(t.big ? { gridColumn: "span 2", gridRow: "span 2" } : {}) } as CSSProperties}>
              <Icon name={t.icon} size={64} strokeWidth={t.big ? 1.3 : 1.6} />
            </div>
          ))}
        </div>
      </section>

      <section className="wrap section-tight">
        <div className="doors">
          <Link className="door door-services" to="/services">
            <div><h3>Book a service</h3><p>Choose a provider yourself, or tell us the job and we'll match you with someone available.</p></div>
            <span className="go">Find a provider<Icon name="arrow-right" /></span>
            <Icon name="wrench" size={150} className="glyph" />
          </Link>
          <Link className="door door-shop" to="/shop">
            <div><h3>Shop and deliver</h3><p>Fill a basket from a local store. A personal shopper buys it and delivers in the window you pick.</p></div>
            <span className="go">Browse stores<Icon name="arrow-right" /></span>
            <Icon name="basket" size={150} className="glyph" />
          </Link>
          <Link className="door door-request" to="/request">
            <div><h3>Request anything</h3><p>Can't see what you need? Describe it and our team will tell you if we can help.</p></div>
            <span className="go">Make a request<Icon name="arrow-right" /></span>
            <Icon name="sparkle" size={150} className="glyph" />
          </Link>
        </div>
      </section>

      <section className="wrap section theme-services">
        <div className="stack stack-l">
          <div className="row between">
            <div className="stack stack-s"><span className="eyebrow">Services across the UK</span><h2>Pick a category</h2></div>
            <Link className="btn btn-secondary" to="/book">Match me automatically</Link>
          </div>
          <div className="grid cols-4">
            {categories.map((c) => (
              <Link key={c.slug} className="cat" to={`/services/${c.slug}`}>
                <span className="ico"><CategoryIcon name={c.icon} /></span>
                <span className="grow" style={{ minWidth: 0 }}>{c.name}{c.children > 0 && <small>{c.children} specialisms</small>}</span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="wrap section-tight theme-services">
        <div className="stack stack-l">
          <div className="stack stack-s"><span className="eyebrow">How booking works</span><h2>Clear from request to completion</h2></div>
          <div className="steps-3">
            <div className="step"><h3>Say what you need</h3><p className="soft">Choose a listing, or describe the job and set the most you're willing to pay. Add photos if they help.</p></div>
            <div className="step"><h3>A provider accepts</h3><p className="soft">You see the price before you pay. Quotes and any later price change need your approval first.</p></div>
            <div className="step"><h3>Pay, then confirm</h3><p className="soft">Payment confirms the booking. The provider is paid only after the work is marked complete and you've confirmed it.</p></div>
          </div>
        </div>
      </section>

      <section className="wrap section theme-shop">
        <div className="band band-wash stack stack-l">
          <div className="row between top">
            <div className="stack stack-s" style={{ maxWidth: 560 }}>
              <span className="eyebrow">Shopping and delivery</span>
              <h2>Your list, bought in store and brought over</h2>
              <p className="soft">One store per order. If something's missing, your shopper asks before replacing it — and you're only charged for what's actually bought.</p>
            </div>
            <Link className="btn btn-tangerine" to="/shop">Browse stores</Link>
          </div>
          {stores.length > 0 ? (
            <div className="grid cols-3">
              {stores.map((s) => (
                <Link key={s.slug} className="cat" to={`/shop/${s.slug}`} style={{ background: "var(--surface)" }}>
                  <span className="ico"><Icon name={s.kind === "grocery" ? "basket" : "store"} size={22} /></span>
                  <span className="grow" style={{ minWidth: 0 }}>{s.name}<small>{s.kind === "grocery" ? "Groceries" : "General retail"} · {s.products} {s.products === 1 ? "product" : "products"}</small></span>
                </Link>
              ))}
            </div>
          ) : <p className="muted">No stores have been published yet.</p>}
          <p className="small muted">{coverage.length > 0 ? `Delivering to postcodes starting ${coverage.join(", ")}.` : "Delivery areas haven't been published yet."}</p>
        </div>
      </section>

      <section className="wrap section-tight">
        <div className="stack stack-l">
          <div className="stack stack-s"><span className="eyebrow">Straightforward pricing</span><h2>You see the price before you pay</h2></div>
          <div className="facts">
            <div className="fact"><b>No booking fee</b><span className="soft">For services you pay the provider's price. Providers set their own rates; our 10% commission comes out of their side.</span></div>
            <div className="fact"><b>Shelf price + service</b><span className="soft">Shopping is priced from the store's shelf price plus our service markup, with one delivery fee per order shown at checkout.</span></div>
            <div className="fact"><b>Changes need your OK</b><span className="soft">Quotes, price changes and replacements are never applied until you approve them.</span></div>
          </div>
          <div><Link className="link" to="/about">See exactly how pricing works</Link></div>
        </div>
      </section>

      <section className="wrap section-tight">
        <div className="band band-ink">
          <div className="row between">
            <div className="stack stack-s" style={{ maxWidth: 560 }}>
              <h2>Work with SoConvenient</h2>
              <p className="lede">Offer your services to customers across the UK, or shop and deliver for people nearby. Every application is reviewed by our team.</p>
            </div>
            <div className="row">
              <Link className="btn btn-butter" to="/become-a-provider">Become a provider</Link>
              <Link className="btn btn-secondary" to="/drive">Shop and deliver</Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
