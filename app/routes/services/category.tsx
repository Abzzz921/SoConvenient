import { Form, Link, data, useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { ctxOf, pageParam, param, q } from "~/.server/load";
import { listCategories, searchListings } from "~/.server/providers";
import { ListingCard } from "~/components/cards";
import { CategoryIcon, Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { Empty, Notice, Pager } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const url = new URL(args.request.url);
  const categories = await listCategories(ctx.db, "service");
  const category = categories.find((c) => c.slug === args.params.category);
  if (!category) throw data({ message: "Not found." }, { status: 404 });
  const parent = category.parent_id ? categories.find((c) => c.id === category.parent_id) ?? null : null;
  const results = await q(searchListings(ctx, {
    category: category.slug, q: param(url, "q"), postcode: param(url, "postcode"), pricing: param(url, "pricing"), sort: param(url, "sort"),
    urgent: url.searchParams.get("urgent") === "1", online: url.searchParams.get("online") === "1", page: pageParam(url),
  }));
  return {
    category: { id: category.id, slug: category.slug, name: category.name, description: category.description, icon: category.icon ?? parent?.icon ?? null, regulated: category.regulated === 1, required_checks: category.required_checks, bookings_enabled: category.bookings_enabled === 1 },
    parent: parent && { slug: parent.slug, name: parent.name },
    children: categories.filter((c) => c.parent_id === category.id).map((c) => ({ slug: c.slug, name: c.name })),
    results,
  };
}

export const meta = ({ data: d }: { data?: { category: { name: string; description: string | null } } }) =>
  pageTitle(d?.category.name ?? "Services", d?.category.description ?? undefined);

export default function ServiceCategory() {
  const { category, parent, children, results } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  const filtered = ["q", "postcode", "pricing", "urgent", "online"].some((k) => sp.get(k));
  return (
    <div className="wrap section-tight theme-services">
      <div className="stack stack-l">
        <header className="stack">
          <Link className="back" to={parent ? `/services/${parent.slug}` : "/services"}><Icon name="arrow-left" size={16} />{parent ? parent.name : "All services"}</Link>
          <div className="row between top">
            <div className="row nowrap-row top">
              <span className="cat" style={{ padding: 0, border: 0, background: "none" }}><span className="ico" style={{ width: 56, height: 56, borderRadius: 18 }}><CategoryIcon name={category.icon} size={28} /></span></span>
              <div className="stack stack-s"><h1>{category.name}</h1>{category.description && <p className="lede">{category.description}</p>}</div>
            </div>
            {category.bookings_enabled && <Link className="btn btn-cobalt" to={`/book?category=${category.id}`}>Match me automatically</Link>}
          </div>
          {category.regulated && <Notice icon="shield">Providers are approved for this category only after our team has checked their evidence{category.required_checks ? `: ${category.required_checks}` : ""}.</Notice>}
          {!category.bookings_enabled && <Notice tone="warn">Bookings in this category aren't open at the moment.</Notice>}
          {children.length > 0 && <div className="chips">{children.map((c) => <Link key={c.slug} className="chip" to={`/services/${c.slug}`}>{c.name}</Link>)}</div>}
        </header>

        <Form method="get" className="card card-flat filters">
          <div className="field"><label htmlFor="f-q">Keyword</label><input id="f-q" className="input" type="search" name="q" defaultValue={sp.get("q") ?? ""} maxLength={80} /></div>
          <div className="field"><label htmlFor="f-pc">Your postcode</label><input id="f-pc" className="input" name="postcode" defaultValue={sp.get("postcode") ?? ""} placeholder="e.g. RM9 5XX" maxLength={10} autoComplete="postal-code" /></div>
          <div className="field"><label htmlFor="f-pr">Pricing</label>
            <select id="f-pr" className="select" name="pricing" defaultValue={sp.get("pricing") ?? ""}><option value="">Any</option><option value="fixed">Fixed price</option><option value="hourly">Hourly rate</option><option value="quote">Quote</option></select></div>
          <div className="field"><label htmlFor="f-so">Sort by</label>
            <select id="f-so" className="select" name="sort" defaultValue={sp.get("sort") ?? ""}><option value="">Newest</option><option value="price">Lowest price</option><option value="rating">Highest rated</option><option value="distance">Nearest (needs postcode)</option></select></div>
          <label className="check" style={{ alignSelf: "center" }}><input type="checkbox" name="urgent" value="1" defaultChecked={sp.get("urgent") === "1"} /><span>Takes urgent jobs</span></label>
          <label className="check" style={{ alignSelf: "center" }}><input type="checkbox" name="online" value="1" defaultChecked={sp.get("online") === "1"} /><span>Online now</span></label>
          <button className="btn">Apply</button>
        </Form>

        {results.areaUnderstood === false && <Notice tone="warn">We didn't recognise that postcode, so results aren't filtered by area.</Notice>}
        <p className="muted small">{results.total} {results.total === 1 ? "listing" : "listings"}{sp.get("postcode") && results.areaUnderstood ? ` covering ${sp.get("postcode")!.toUpperCase()}` : ""}</p>
        {results.items.length > 0 ? <div className="grid cols-3">{results.items.map((l) => <ListingCard key={l.id} l={l} />)}</div> : (
          <Empty icon="search" title={filtered ? "No listings match those filters" : "No providers are listed here yet"}
            action={<div className="row" style={{ justifyContent: "center" }}>{filtered && <Link className="btn btn-secondary" to="?">Clear filters</Link>}<Link className="btn" to="/request">Request this service</Link></div>}>
            {filtered ? "Try widening your search, or send us a request and we'll see if we can help." : "Approved providers appear here once they publish a service in this category. Tell us what you need and we'll see if we can help."}
          </Empty>
        )}
        <Pager page={results.page} hasMore={results.page * results.pageSize < results.total} />
      </div>
    </div>
  );
}
