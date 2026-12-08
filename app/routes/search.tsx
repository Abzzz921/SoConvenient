import { Form, Link, useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { ctxOf, pageParam, param, q } from "~/.server/load";
import { searchListings } from "~/.server/providers";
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
  const [services, products] = await Promise.all([
    q(searchListings(ctx, { q: term, postcode, page: pageParam(url) })),
    term && term.length >= 2 ? searchProducts(ctx, term) : [],
  ]);
  return { term, postcode, services, products };
}

export const meta = () => [...pageTitle("Search"), { name: "robots", content: "noindex" }];

export default function Search() {
  const { term, postcode, services, products } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  const nothing = services.items.length === 0 && products.length === 0;
  return (
    <div className="wrap section-tight">
      <div className="stack stack-l">
        <h1>Search</h1>
        <Form method="get" role="search" className="hero-search" style={{ maxWidth: 720 }} key={sp.toString()}>
          <label className="hs-field"><Icon name="search" /><span className="sr-only">Search</span><input type="search" name="q" defaultValue={term ?? ""} placeholder="Services and products" maxLength={80} autoFocus={!term} /></label>
          <span className="hs-div" aria-hidden="true" />
          <label className="hs-field hs-pc"><Icon name="pin" /><span className="sr-only">Postcode</span><input name="postcode" defaultValue={postcode ?? ""} placeholder="Postcode" maxLength={10} autoComplete="postal-code" /></label>
          <button className="btn btn-l">Search</button>
        </Form>
        {services.areaUnderstood === false && <Notice tone="warn">We didn't recognise that postcode, so service results aren't filtered by area.</Notice>}

        {nothing ? (
          <Empty icon="search" title={term ? `Nothing found for “${term}”` : "No providers are listed yet"} action={<Link className="btn" to="/request">Request it instead</Link>}>
            {term ? "Check the spelling or try a broader term. If we don't have it, tell us what you need and our team will look into it." : "Approved providers and store products appear here once they're published."}
          </Empty>
        ) : (
          <>
            <section className="stack theme-services">
              <div className="row between"><h2>Services</h2><span className="muted small">{services.total} {services.total === 1 ? "result" : "results"}{postcode && services.areaUnderstood ? ` covering ${postcode.toUpperCase()}` : ""}</span></div>
              {services.items.length > 0 ? <div className="grid cols-3">{services.items.map((l) => <ListingCard key={l.id} l={l} />)}</div> : <p className="muted">No services match.</p>}
              <Pager page={services.page} hasMore={services.page * services.pageSize < services.total} />
            </section>
            {term && (
              <section className="stack theme-shop">
                <div className="row between"><h2>Products</h2><span className="muted small">{products.length}{products.length === 24 ? "+" : ""} {products.length === 1 ? "result" : "results"}</span></div>
                {products.length > 0 ? <div className="pgrid">{products.map((p) => <ProductTile key={`${p.branch_slug}/${p.slug}`} p={{ ...p, variant_count: 2 }} branchSlug={p.branch_slug} />)}</div> : <p className="muted">No products match.</p>}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
