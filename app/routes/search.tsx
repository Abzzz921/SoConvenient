import { Form, Link, useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { ctxOf, pageParam, param, q } from "~/.server/load";
import { listCategories, searchListings } from "~/.server/providers";
import { searchProducts } from "~/.server/retail";
import { ListingCard, ProductTile } from "~/components/cards";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { Empty, Notice, Pager } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const url = new URL(args.request.url);
  const term = param(url, "q");
  const postcode = param(url, "postcode");
  const [services, products, all] = await Promise.all([
    q(searchListings(ctx, { q: term, postcode, page: pageParam(url) })),
    term && term.length >= 2 ? searchProducts(ctx, term) : [],
    term && term.length >= 2 ? listCategories(ctx.db, "service") : [],
  ]);
  // "plumber" should find Plumbing: compare word stems against category names and descriptions.
  const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const stems = words(term ?? "").filter((w) => w.length >= 3).map((w) => (w.length > 5 ? w.slice(0, Math.max(4, w.length - 3)) : w));
  const categories = stems.length === 0 ? [] : all
    .filter((c) => { const hay = words(`${c.name} ${c.description ?? ""}`); return stems.every((s) => hay.some((h) => (s.length > 3 ? h.startsWith(s) : h === s))); })
    .slice(0, 8).map((c) => ({ slug: c.slug, name: c.name }));
  return { term, postcode, services, products, categories };
}

export const meta = () => [...pageTitle("Search"), { name: "robots", content: "noindex" }];

export default function Search() {
  const { term, postcode, services, products, categories } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  const nothing = services.items.length === 0 && products.length === 0 && categories.length === 0;
  return (
    <div className="wrap section-tight">
      <div className="stack stack-l">
        <h1>Search</h1>
        <Form method="get" role="search" className="hero-search" key={sp.toString()}>
          <label className="hs-field"><Icon name="search" size={20} /><span className="sr-only">Search</span><input type="search" name="q" defaultValue={term ?? ""} placeholder="Services and products" maxLength={80} autoFocus={!term} /></label>
          <span className="hs-div" aria-hidden="true" />
          <label className="hs-field hs-pc"><Icon name="pin" size={20} /><span className="sr-only">Postcode</span><input name="postcode" defaultValue={postcode ?? ""} placeholder="Postcode" maxLength={10} autoComplete="postal-code" /></label>
          <button className="btn">Search</button>
        </Form>
        {services.areaUnderstood === false && <Notice tone="warn">We didn't recognise that postcode, so service results aren't filtered by area.</Notice>}

        {nothing ? (
          <Empty title={term ? `Nothing found for “${term}”` : "No providers are listed yet"} action={<Link className="btn btn-secondary" to="/request">Request it instead</Link>}>
            {term ? "Check the spelling or try a broader term. If we don't have it, send us a request." : "Approved providers and store products appear here once they're published."}
          </Empty>
        ) : (
          <div className="stack stack-xl">
            {categories.length > 0 && (
              <section className="stack">
                <div className="sec-head"><h2>Categories</h2></div>
                <nav className="chips" aria-label="Matching categories">{categories.map((c) => <Link key={c.slug} className="chip" to={`/services/${c.slug}`}>{c.name}</Link>)}</nav>
              </section>
            )}
            <section className="stack">
              <div className="sec-head"><h2>Services</h2><span className="muted small">{services.total} {services.total === 1 ? "result" : "results"}{postcode && services.areaUnderstood ? ` covering ${postcode.toUpperCase()}` : ""}</span></div>
              {services.items.length > 0 ? <div className="lrows">{services.items.map((l) => <ListingCard key={l.id} l={l} />)}</div> : <p className="muted">No services match.</p>}
              <Pager page={services.page} hasMore={services.page * services.pageSize < services.total} />
            </section>
            {term && (
              <section className="stack">
                <div className="sec-head"><h2>Products</h2><span className="muted small">{products.length}{products.length === 24 ? "+" : ""} {products.length === 1 ? "result" : "results"}</span></div>
                {products.length > 0 ? <div className={products.some((p) => p.image_key) ? "pgrid" : "plist"}>{products.map((p) => <ProductTile key={`${p.branch_slug}/${p.slug}`} p={p} branchSlug={p.branch_slug} />)}</div> : <p className="muted">No products match.</p>}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
