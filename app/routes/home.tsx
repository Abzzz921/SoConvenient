import { useState, type CSSProperties } from "react";
import { Form, Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { listCategories } from "~/.server/providers";
import { listStores } from "~/.server/retail";
import { CategoryTile, FEATURED, Photo, hasPhoto } from "~/components/art";
import { Icon } from "~/components/icons";
import { rememberArea, useRoot } from "~/components/shell";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const [categories, stores] = await Promise.all([listCategories(ctx.db, "service"), listStores(ctx)]);
  const top = categories.filter((c) => !c.parent_id).map((c) => ({ slug: c.slug, name: c.name, icon: c.icon }));
  const featured = FEATURED.flatMap((slug) => top.filter((c) => c.slug === slug));
  return {
    featured,
    more: top.filter((c) => !featured.includes(c)).slice(0, 8),
    total: top.length,
    stores: stores.branches.slice(0, 4).map((b) => ({ slug: b.slug, name: b.name, kind: b.kind })),
    coverage: stores.coverage,
  };
}

export default function Home() {
  const { featured, more, total, stores, coverage } = useLoaderData<typeof loader>();
  const { servicesOpen, retailOpen, area } = useRoot();
  const [pcError, setPcError] = useState(false);
  return (
    <>
      <section className="hero on-dark">
        <div className="wrap stack stack-l">
          <h1 className="display rise">Whatever needs doing.<br />Done.</h1>
          <p className="lede rise">Book approved local professionals for your home, your car and everything in between.</p>
          <div className="stack rise">
            <Form action="/search" method="get" role="search" className="hero-search" onSubmit={(e) => {
              const pc = (e.currentTarget.elements.namedItem("pc") as HTMLInputElement).value.trim();
              if (pc && !rememberArea(pc)) { e.preventDefault(); setPcError(true); }
            }}>
              <label className="hs-field">
                <Icon name="search" size={20} />
                <span className="sr-only">What do you need?</span>
                <input type="search" name="q" placeholder="What do you need?" maxLength={80} />
              </label>
              <span className="hs-div" aria-hidden="true" />
              <label className="hs-field hs-pc">
                <Icon name="pin" size={18} />
                <span className="sr-only">Your postcode</span>
                <input id="pc" defaultValue={area ?? ""} placeholder="Postcode" maxLength={10} autoComplete="postal-code" aria-invalid={pcError || undefined} onInput={() => setPcError(false)} />
              </label>
              <button className="btn">Search</button>
            </Form>
            {pcError && <p className="status" role="alert">Enter a full UK postcode, like RM9 6BF, or leave it empty.</p>}
            {(!servicesOpen || !retailOpen) && (
              <p className="status">
                {!servicesOpen && !retailOpen ? "Bookings and orders haven't opened yet." : !servicesOpen ? "Service bookings haven't opened yet. Shopping is available." : "Shopping orders haven't opened yet. Service bookings are available."}
              </p>
            )}
          </div>
        </div>
        {featured.length > 0 && (
          <nav className="strip" aria-label="Popular services">
            {featured.map((c, i) => (
              <Link key={c.slug} to={`/services/${c.slug}`} style={{ "--i": i } as CSSProperties}>
                {hasPhoto(c.slug) && <Photo slug={c.slug} sizes="(min-width: 860px) 20vw, 64vw" eager />}
                <b>{c.name}</b>
              </Link>
            ))}
          </nav>
        )}
      </section>

      <section className="wrap section">
        <div className="stack stack-xl">
          <div className="sec-head bare">
            <h2 className="headline">Every kind of help. <span>One place to book it.</span></h2>
            <Link className="more" to="/services">All {total} services<Icon name="chevron-right" size={16} /></Link>
          </div>
          <div className="tiles">{more.map((c) => <CategoryTile key={c.slug} c={c} />)}</div>
          <div className="row between rule-top">
            <div className="stack stack-s">
              <h3>You choose the service. We find the provider.</h3>
              <p className="soft">Book now or for later, get urgent help, or compare quotes for a bigger job.</p>
            </div>
            <div className="row row-l">
              <Link className="btn" to="/book">Book a service</Link>
              <Link className="link" to="/request">Request something else</Link>
            </div>
          </div>
        </div>
      </section>

      <section className="wash">
        <div className="wrap section stack stack-xl">
          <h2 className="headline">Know who's coming. <span>Know what it costs.</span></h2>
          <div className="assure">
            <div><h3>Reviewed before they work</h3><p>Every provider is reviewed by our team before they can take work. Regulated trades need evidence of qualification.</p></div>
            <div><h3>The price comes first</h3><p>Providers set their own prices and you see the full amount before you pay. There is no booking fee.</p></div>
            <div><h3>Nothing changes without you</h3><p>Quotes, price changes and replacement items only go ahead once you approve them.</p></div>
          </div>
          <div><Link className="more" to="/about">How SoConvenient works<Icon name="chevron-right" size={16} /></Link></div>
        </div>
      </section>

      <section className="wrap section">
        <div className="feature">
          <div className="ph"><Photo slug="shopping" sizes="(min-width: 860px) 600px, 92vw" /></div>
          <div className="stack stack-l">
            <div className="stack">
              <h2 className="headline">Shopping, delivered.</h2>
              <p className="lede">A shopper buys your order in store and brings it to your door.</p>
            </div>
            {stores.length > 0 ? (
              <div className="rule">
                {stores.map((s) => (
                  <Link key={s.slug} className="cat" to={`/shop/${s.slug}`}>
                    <span className="grow">{s.name}</span>
                    <span className="small muted">{s.kind === "grocery" ? "Groceries" : "General retail"}</span>
                  </Link>
                ))}
              </div>
            ) : <p className="soft">No stores are open for orders yet.</p>}
            <p className="small muted">{coverage.length > 0 ? `Currently delivering to ${coverage.join(", ")}.` : "Delivery areas haven't been published yet."}</p>
            <div><Link className="btn btn-secondary" to="/shop">Browse stores</Link></div>
          </div>
        </div>
      </section>

      <section className="dark on-dark">
        <div className="wrap section row between">
          <div className="stack stack-s">
            <h2 className="headline">Work with SoConvenient.</h2>
            <p className="lede">Offer your services, or shop and deliver for people nearby. Applying is free.</p>
          </div>
          <div className="row">
            <Link className="btn btn-light" to="/become-a-provider">Become a provider</Link>
            <Link className="btn btn-outline-light" to="/drive">Shop and deliver</Link>
          </div>
        </div>
      </section>
    </>
  );
}
