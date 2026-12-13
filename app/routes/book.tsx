import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listAddresses } from "~/.server/comms";
import { param, userCtx } from "~/.server/load";
import { listCategories } from "~/.server/providers";
import { BOOKING_KINDS, BookingForm, type BookingKind } from "~/components/bookform";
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
  const url = new URL(args.request.url);
  const wanted = param(url, "category");
  const type = param(url, "type");
  return { categories, initial: categories.some((c) => c.id === wanted) ? wanted : null, kind: (type && type in BOOKING_KINDS ? type : "scheduled") as BookingKind, addresses: await listAddresses(ctx), now: ctx.now };
}

export const meta = () => pageTitle("Book a service");

export default function BookAuto() {
  const { categories, initial, kind, addresses, now } = useLoaderData<typeof loader>();
  return (
    <div className="wrap section-tight">
      <div className="stack stack-l">
        <header>
          <Link className="back" to="/services"><Icon name="arrow-left" size={16} />All services</Link>
          <div className="stack stack-s">
            <h1>Book a service</h1>
            <p className="lede">Tell us what you need. We find an approved provider who covers your area and confirms they're free.</p>
          </div>
        </header>
        <BookingForm key={`${initial}:${kind}`} categories={categories} initialCategory={initial} initialKind={kind} addresses={addresses} now={now} />
      </div>
    </div>
  );
}
