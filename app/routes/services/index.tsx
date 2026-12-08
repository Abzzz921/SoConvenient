import { Form, Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { listCategories, searchListings } from "~/.server/providers";
import { ListingCard } from "~/components/cards";
import { CategoryIcon, Icon } from "~/components/icons";
import { pageTitle, useRoot } from "~/components/shell";
import { Empty, Notice } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const [categories, latest] = await Promise.all([listCategories(ctx.db, "service"), searchListings(ctx, { page: 1 })]);
  return {
    categories: categories.filter((c) => !c.parent_id).map((c) => ({ slug: c.slug, name: c.name, icon: c.icon, description: c.description })),
    latest: latest.items.slice(0, 6), total: latest.total,
  };
}

export const meta = () => pageTitle("Services", "Browse service categories and book an approved local provider anywhere in the UK.");

export default function Services() {
  const { categories, latest, total } = useLoaderData<typeof loader>();
  const { servicesOpen } = useRoot();
  return (
    <div className="wrap section-tight theme-services">
      <div className="stack stack-xl">
        <header className="stack stack-l">
          <div className="stack">
            <span className="eyebrow">Services across the UK</span>
            <h1>Find someone for the job</h1>
            <p className="lede">Browse by category and choose a provider yourself, or describe the job and let us match you with someone available.</p>
          </div>
          <Form action="/search" method="get" role="search" className="hero-search" style={{ maxWidth: 720 }}>
            <label className="hs-field"><Icon name="search" /><span className="sr-only">What do you need?</span><input type="search" name="q" placeholder="Search services" maxLength={80} /></label>
            <span className="hs-div" aria-hidden="true" />
            <label className="hs-field hs-pc"><Icon name="pin" /><span className="sr-only">Postcode</span><input name="postcode" placeholder="Postcode" autoComplete="postal-code" maxLength={10} /></label>
            <button className="btn btn-cobalt btn-l">Search</button>
          </Form>
          {!servicesOpen && <Notice icon="info">Service bookings haven't opened yet. You can browse providers now; booking and payment will be available once SoConvenient opens.</Notice>}
        </header>

        <section className="stack stack-l">
          <div className="row between"><h2>Categories</h2><Link className="btn btn-secondary" to="/book">Match me automatically</Link></div>
          <div className="grid cols-3">
            {categories.map((c) => (
              <Link key={c.slug} className="cat" to={`/services/${c.slug}`}>
                <span className="ico"><CategoryIcon name={c.icon} /></span>
                <span className="grow" style={{ minWidth: 0 }}>{c.name}{c.description && <small style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.description}</small>}</span>
              </Link>
            ))}
          </div>
        </section>

        <section className="stack stack-l">
          <div className="row between"><h2>Recently listed</h2>{total > latest.length && <Link className="link" to="/search">See all {total}</Link>}</div>
          {latest.length > 0 ? <div className="grid cols-3">{latest.map((l) => <ListingCard key={l.id} l={l} />)}</div> : (
            <Empty icon="briefcase" title="No providers are listed yet" action={<Link className="btn" to="/become-a-provider">Become a provider</Link>}>
              Approved providers appear here as soon as they publish a service. If you offer a service, you can apply today.
            </Empty>
          )}
        </section>
      </div>
    </div>
  );
}
