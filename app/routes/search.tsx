import { Form, Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf, param } from "~/.server/load";
import { listCategories } from "~/.server/providers";
import { searchProducts } from "~/.server/retail";
import { ProductTile } from "~/components/cards";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { Empty } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const term = param(new URL(args.request.url), "q");
  const [products, all] = await Promise.all([
    term && term.length >= 2 ? searchProducts(ctx, term) : [],
    listCategories(ctx.db, "service"),
  ]);
  // "plumber" should find Plumbing: compare word stems against service names and descriptions.
  const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const stems = words(term ?? "").filter((w) => w.length >= 3).map((w) => (w.length > 5 ? w.slice(0, Math.max(4, w.length - 3)) : w));
  const categories = stems.length === 0 ? [] : all
    .filter((c) => { const hay = words(`${c.name} ${c.description ?? ""}`); return stems.every((s) => hay.some((h) => (s.length > 3 ? h.startsWith(s) : h === s))); })
    .map((c) => ({ slug: c.slug, name: c.name, description: c.description }));
  return { term, products, categories };
}

export const meta = () => [...pageTitle("Search"), { name: "robots", content: "noindex" }];

export default function Search() {
  const { term, products, categories } = useLoaderData<typeof loader>();
  return (
    <div className="wrap section-tight">
      <div className="stack stack-l">
        <h1>Search</h1>
        <Form method="get" role="search" className="hero-search" key={term ?? ""}>
          <label className="hs-field"><Icon name="search" size={20} /><span className="sr-only">Search</span><input type="search" name="q" defaultValue={term ?? ""} placeholder="Services and products" maxLength={80} autoFocus={!term} /></label>
          <button className="btn">Search</button>
        </Form>

        {!term ? <p className="muted">Search for a service, such as plumbing or cleaning, or for a product from our stores.</p>
          : categories.length === 0 && products.length === 0 ? (
          <Empty title={`Nothing found for “${term}”`} action={<Link className="btn btn-secondary" to="/request">Request it instead</Link>}>
            Check the spelling or try a broader term. If we don't have it, send us a request.
          </Empty>
        ) : (
          <div className="stack stack-xl">
            <section className="stack">
              <div className="sec-head"><h2>Services</h2><Link className="link" to="/services">All services</Link></div>
              {categories.length === 0 ? <p className="muted">No services match.</p> : (
                <div>{categories.map((c) => (
                  <Link key={c.slug} className="cat" to={`/services/${c.slug}`}><span className="grow">{c.name}{c.description && <small>{c.description}</small>}</span><Icon name="chevron-right" size={18} className="muted" /></Link>
                ))}</div>
              )}
            </section>
            {products.length > 0 && (
              <section className="stack">
                <div className="sec-head"><h2>Products</h2><span className="muted small">{products.length}{products.length === 24 ? "+" : ""} {products.length === 1 ? "result" : "results"}</span></div>
                <div className={products.some((p) => p.image_key) ? "pgrid" : "plist"}>{products.map((p) => <ProductTile key={`${p.branch_slug}/${p.slug}`} p={p} branchSlug={p.branch_slug} />)}</div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
