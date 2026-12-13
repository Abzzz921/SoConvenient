import { Form, Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { listCategories } from "~/.server/providers";
import { CategoryTile } from "~/components/art";
import { Icon } from "~/components/icons";
import { pageTitle, useRoot } from "~/components/shell";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const categories = await listCategories(ctx.db, "service");
  return { categories: categories.filter((c) => !c.parent_id).map((c) => ({ slug: c.slug, name: c.name, icon: c.icon, description: c.description })) };
}

export const meta = () => pageTitle("Services", "Choose a service and we'll find an approved local provider, anywhere in the UK.");

export default function Services() {
  const { categories } = useLoaderData<typeof loader>();
  const { servicesOpen } = useRoot();
  return (
    <div className="wrap section-tight">
      <div className="stack stack-xl">
        <header className="stack stack-l">
          <div className="stack">
            <h1>Services</h1>
            <p className="lede">Choose what you need done. We'll find an approved provider who is free and covers your area.</p>
          </div>
          <Form action="/search" method="get" role="search" className="hero-search">
            <label className="hs-field"><Icon name="search" size={20} /><span className="sr-only">What do you need?</span><input type="search" name="q" placeholder="Search services" maxLength={80} /></label>
            <button className="btn">Search</button>
          </Form>
          {!servicesOpen && <p className="small muted">Service bookings haven't opened yet. You can look around now.</p>}
        </header>

        <section className="stack stack-l">
          <div className="sec-head bare"><h2>All services</h2><Link className="link" to="/book">Book a service</Link></div>
          <div className="tiles">{categories.map((c) => <CategoryTile key={c.slug} c={c} />)}</div>
        </section>
      </div>
    </div>
  );
}
