import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listAddresses } from "~/.server/comms";
import { param, userCtx } from "~/.server/load";
import { listCategories } from "~/.server/providers";
import { BookingForm } from "~/components/bookform";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  const all = await listCategories(ctx.db, "service");
  const byId = new Map(all.map((c) => [c.id, c]));
  // A category is bookable when it and its parent are both open for bookings.
  const categories = all
    .filter((c) => c.bookings_enabled === 1 && (!c.parent_id || byId.get(c.parent_id)?.bookings_enabled === 1))
    .map((c) => ({ id: c.id, name: c.name, parent: c.parent_id ? byId.get(c.parent_id)?.name ?? null : null, sort: `${c.parent_id ? byId.get(c.parent_id)?.name : c.name}|${c.parent_id ? c.name : ""}` }))
    .sort((a, b) => a.sort.localeCompare(b.sort))
    .map(({ sort: _sort, ...c }) => c);
  const wanted = param(new URL(args.request.url), "category");
  return { categories, initial: categories.some((c) => c.id === wanted) ? wanted : null, addresses: await listAddresses(ctx), now: ctx.now };
}

export const meta = () => pageTitle("Automatic matching");

export default function BookAuto() {
  const { categories, initial, addresses, now } = useLoaderData<typeof loader>();
  return (
    <div className="wrap section-tight theme-services">
      <div className="stack stack-l">
        <header>
          <Link className="back" to="/services"><Icon name="arrow-left" size={16} />All services</Link>
          <div className="stack stack-s">
            <span className="eyebrow">Automatic matching</span>
            <h1>Tell us the job. We'll find someone.</h1>
            <p className="lede">Your request is offered to approved providers who cover your area and are free at that time, best match first — and never above the price you set.</p>
          </div>
        </header>
        <BookingForm categories={categories} initialCategory={initial} addresses={addresses} now={now} />
      </div>
    </div>
  );
}
