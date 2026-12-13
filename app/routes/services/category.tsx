import { Form, Link, data, useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { areaOf, ctxOf, param, q } from "~/.server/load";
import { listCategories, serviceSummary } from "~/.server/providers";
import { Photo, hasPhoto } from "~/components/art";
import { BOOKING_KINDS, type BookingKind } from "~/components/bookform";
import { Icon, Stars } from "~/components/icons";
import { pageTitle, rememberArea, useRoot } from "~/components/shell";
import { Notice } from "~/components/ui";
import { gbp, londonParts } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const url = new URL(args.request.url);
  const categories = await listCategories(ctx.db, "service");
  const category = categories.find((c) => c.slug === args.params.category);
  if (!category) throw data({ message: "Not found." }, { status: 404 });
  const parent = category.parent_id ? categories.find((c) => c.id === category.parent_id) ?? null : null;
  // A postcode typed here wins; otherwise the visitor's remembered area answers "who covers me?" without asking again.
  const postcode = param(url, "postcode") ?? areaOf(args.request);
  const summary = await q(serviceSummary(ctx, { category: category.slug, postcode, availableOn: param(url, "on"), urgent: url.searchParams.get("urgent") === "1" }));
  return {
    today: londonParts(ctx.now).date,
    category: { id: category.id, slug: category.slug, name: category.name, description: category.description, regulated: category.regulated === 1, required_checks: category.required_checks, open: category.bookings_enabled === 1 && (!parent || parent.bookings_enabled === 1) },
    parent: parent && { slug: parent.slug, name: parent.name },
    children: categories.filter((c) => c.parent_id === category.id).map((c) => ({ slug: c.slug, name: c.name })),
    summary, postcode,
  };
}

export const meta = ({ data: d }: { data?: { category: { name: string; description: string | null } } }) =>
  pageTitle(d?.category.name ?? "Services", d?.category.description ?? undefined);

export default function ServiceCategory() {
  const { category, parent, children, summary: s, today, postcode } = useLoaderData<typeof loader>();
  const { servicesOpen } = useRoot();
  const [sp] = useSearchParams();
  const filtered = !!postcode || ["on", "urgent"].some((k) => sp.get(k));
  const photo = [category.slug, parent?.slug].find(hasPhoto);
  const book = (kind?: BookingKind) => `/book?category=${category.id}${kind ? `&type=${kind}` : ""}`;
  const title = (
    <div className="row between" style={{ alignItems: "flex-end" }}>
      <div className="stack stack-s"><h1>{category.name}</h1>{category.description && <p className="lede">{category.description}</p>}</div>
      {category.open && <Link className={photo ? "btn btn-light" : "btn"} to={book()}>Book now</Link>}
    </div>
  );
  return (
    <div className="wrap section-tight">
      <div className="stack stack-xl">
        <header className="stack">
          <Link className="back" to={parent ? `/services/${parent.slug}` : "/services"}><Icon name="arrow-left" size={16} />{parent ? parent.name : "All services"}</Link>
          {photo ? <div className="cat-hero on-dark"><Photo slug={photo} sizes="(min-width: 1200px) 1112px, 92vw" eager />{title}</div> : title}
          {category.regulated && <p className="small muted">Providers are approved for this service only after our team has checked their evidence{category.required_checks ? `: ${category.required_checks}` : ""}.</p>}
          {!category.open ? <Notice tone="warn">Bookings for this service aren't open at the moment.</Notice>
            : !servicesOpen && <Notice icon="info">Service bookings haven't opened yet.</Notice>}
          {children.length > 0 && <nav className="chips" aria-label="More specific services">{children.map((c) => <Link key={c.slug} className="chip" to={`/services/${c.slug}`}>{c.name}</Link>)}</nav>}
        </header>

        <section className="stack stack-l">
          <div className="sec-head"><h2>{s.areaUnderstood ? `Near ${postcode!.trim().toUpperCase()}` : "Check your area"}</h2></div>
          <Form method="get" className="filters" preventScrollReset onSubmit={(e) => { const pc = (e.currentTarget.elements.namedItem("postcode") as HTMLInputElement).value.trim(); if (pc) rememberArea(pc); }}>
            <div className="field"><label htmlFor="f-pc">Your postcode</label><input id="f-pc" className="input" name="postcode" defaultValue={postcode ?? ""} placeholder="e.g. RM9 5XX" maxLength={10} autoComplete="postal-code" /></div>
            <div className="field"><label htmlFor="f-on">Available on</label><input id="f-on" className="input" type="date" name="on" min={today} defaultValue={sp.get("on") ?? ""} /></div>
            <label className="check"><input type="checkbox" name="urgent" value="1" defaultChecked={sp.get("urgent") === "1"} /><span>Takes emergencies</span></label>
            <button className="btn btn-secondary">Check</button>
          </Form>
          {s.areaUnderstood === false && <Notice tone="warn">We didn't recognise that postcode, so this covers every area.</Notice>}
          {s.providers === 0 ? (
            <Notice tone="warn">{filtered ? "No approved provider matches that at the moment." : "No approved provider offers this service yet."} {category.open && servicesOpen ? "You can still ask for quotes and our team will look for someone." : ""}</Notice>
          ) : (
            <dl className="dl">
              <dt>Approved providers</dt><dd>{s.providers}{s.areaUnderstood ? ` covering ${postcode!.trim().toUpperCase()}` : ""}</dd>
              {s.fixedFrom != null && <><dt>Fixed price</dt><dd className="num">From {gbp(s.fixedFrom)}</dd></>}
              {s.hourlyFrom != null && <><dt>Hourly rate</dt><dd className="num">From {gbp(s.hourlyFrom)} an hour</dd></>}
              <dt>Bigger jobs</dt><dd>Quoted for your approval</dd>
              {s.rating != null && <><dt>Customer rating</dt><dd className="row row-s"><Stars value={s.rating} size={14} /><span className="num">{s.rating.toFixed(1)}</span><span className="muted">from {s.reviews} {s.reviews === 1 ? "review" : "reviews"}</span></dd></>}
            </dl>
          )}
          <p className="small muted">You choose the service and we find the provider. You'll see who they are and the full price before you pay. Can't find what you need? <Link className="link" to="/request">Send us a request</Link>.</p>
        </section>

        {category.open && (
          <section className="stack stack-l">
            <div className="sec-head bare"><h2>How would you like to book?</h2></div>
            <div className="choices">
              {(Object.keys(BOOKING_KINDS) as BookingKind[]).map((k) => (
                <Link key={k} className="choice" style={{ textDecoration: "none" }} to={book(k)}><b>{BOOKING_KINDS[k].title}</b><span>{BOOKING_KINDS[k].text}</span></Link>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
