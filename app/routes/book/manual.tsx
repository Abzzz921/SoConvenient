import { Link, data, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listAddresses } from "~/.server/comms";
import { userCtx } from "~/.server/load";
import { getPublicListing } from "~/.server/providers";
import { BookingForm } from "~/components/bookform";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { Notice } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  const listing = await getPublicListing(ctx, args.params.listingId!);
  if (!listing) throw data({ message: "That listing is no longer available." }, { status: 404 });
  return { listing, addresses: await listAddresses(ctx), now: ctx.now, own: listing.provider_id === ctx.user.id };
}

export const meta = () => pageTitle("Request a booking");

export default function BookManual() {
  const { listing, addresses, now, own } = useLoaderData<typeof loader>();
  return (
    <div className="wrap section-tight theme-services">
      <div className="stack stack-l">
        <header>
          <Link className="back" to={`/listing/${listing.id}`}><Icon name="arrow-left" size={16} />Back to listing</Link>
          <div className="stack stack-s"><span className="eyebrow">Request {listing.display_name}</span><h1>{listing.title}</h1></div>
        </header>
        {own ? <Notice tone="warn">This is your own listing, so you can't book it.</Notice>
          : listing.bookable !== 1 || listing.allow_manual !== 1 ? <Notice tone="warn">This provider can't be requested directly at the moment. <Link className="link" to={`/book?category=${listing.category_id}`}>Use automatic matching instead</Link>.</Notice>
          : <BookingForm listing={listing} addresses={addresses} now={now} />}
      </div>
    </div>
  );
}
