import { Form, Link, data, useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { ctxOf, pageParam, param, q } from "~/.server/load";
import { getBranch } from "~/.server/retail";
import { ProductTile } from "~/components/cards";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { HoursTable, KIND_LABEL, markupNote, todayHours } from "~/components/shop";
import { Badge, Empty, Notice, Pager } from "~/components/ui";
import { fmtDate, gbp } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const url = new URL(args.request.url);
  const store = await q(getBranch(ctx, args.params.branch!, { q: param(url, "q"), category: param(url, "category"), sort: param(url, "sort"), page: pageParam(url) }));
  if (!store) throw data({ message: "Not found." }, { status: 404 });
  return store;
}

export const meta = ({ data: d }: { data?: { branch: { name: string } } }) => pageTitle(d?.branch.name ?? "Store", d ? `Order from ${d.branch.name} with personal shopping and delivery by SoConvenient.` : undefined);

export default function Branch() {
  const { branch, products, total, page, pageSize, categories, checkoutOpen, feePence, now } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  const category = sp.get("category") ?? "";
  const withCategory = (slug: string) => {
    const next = new URLSearchParams(sp);
    next.delete("page");
    if (slug) next.set("category", slug);
    else next.delete("category");
    return `?${next}`;
  };
  return (
    <div className="wrap section-tight theme-shop">
      <div className="stack stack-l">
        <header className="stack">
          <Link className="back" to="/shop"><Icon name="arrow-left" size={16} />All stores</Link>
          <div className="row between top">
            <div className="stack stack-s">
              <span className="eyebrow">{KIND_LABEL[branch.kind]}</span>
              <h1>{branch.name}</h1>
              <span className="muted">{branch.address}, {branch.postcode} · {todayHours(branch.hours, now)}</span>
            </div>
            {checkoutOpen ? <Badge tone="green">Ordering open</Badge> : <Badge>Browse only</Badge>}
          </div>
          {!checkoutOpen && <Notice icon="info">Ordering from this store isn't open yet. You can browse and add items to your basket in the meantime.</Notice>}
          <p className="small muted">{markupNote(branch.kind)} {feePence != null ? `Shopping and delivery is ${gbp(feePence)} per order.` : "The delivery fee for this type of store hasn't been set yet."}</p>
        </header>

        <div className="row between">
          <Form method="get" className="searchbox" role="search" style={{ maxWidth: 380 }}>
            <Icon name="search" size={18} />
            {category && <input type="hidden" name="category" value={category} />}
            <input type="search" name="q" defaultValue={sp.get("q") ?? ""} placeholder={`Search ${branch.name}`} aria-label={`Search ${branch.name}`} maxLength={80} />
          </Form>
          <Form method="get" className="row row-s">
            {category && <input type="hidden" name="category" value={category} />}
            {sp.get("q") && <input type="hidden" name="q" value={sp.get("q")!} />}
            <label className="small muted" htmlFor="sort">Sort</label>
            <select id="sort" name="sort" className="select" style={{ width: "auto", minHeight: 42 }} defaultValue={sp.get("sort") ?? ""} onChange={(e) => e.currentTarget.form?.requestSubmit()}>
              <option value="">Name</option><option value="price">Price: low to high</option><option value="price-desc">Price: high to low</option>
            </select>
          </Form>
        </div>
        {categories.length > 0 && (
          <nav className="chips" aria-label="Departments">
            <Link className="chip" to={withCategory("")} aria-current={!category ? "true" : undefined} preventScrollReset>All</Link>
            {categories.map((c) => <Link key={c.slug} className="chip" to={withCategory(c.slug)} aria-current={category === c.slug ? "true" : undefined} preventScrollReset>{c.name} <span style={{ opacity: 0.6 }}>{c.n}</span></Link>)}
          </nav>
        )}

        {products.length > 0 ? <div className="pgrid">{products.map((p) => <ProductTile key={p.id} p={p} branchSlug={branch.slug} />)}</div> : (
          <Empty icon="bag" title={sp.get("q") || category ? "No products match" : "No products listed yet"} action={sp.get("q") || category ? <Link className="btn btn-secondary" to="?">Clear filters</Link> : <Link className="btn" to="/request">Request a product</Link>}>
            {sp.get("q") || category ? "Try a different search or department." : "Our team hasn't published products for this store yet. If you need something specific, send us a request."}
          </Empty>
        )}
        <div className="row between"><span className="small muted">{total} {total === 1 ? "product" : "products"}</span></div>
        <Pager page={page} hasMore={page * pageSize < total} />

        <section className="card card-flat stack">
          <h3>Store details</h3>
          <HoursTable hours={branch.hours} />
          {branch.hours_checked_at && <p className="small muted">Opening hours recorded by our team on {fmtDate(branch.hours_checked_at)}. They can change — your shopper works to the store's actual hours.</p>}
        </section>
      </div>
    </div>
  );
}
