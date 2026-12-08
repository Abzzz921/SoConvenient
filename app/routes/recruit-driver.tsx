import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { listStores } from "~/.server/retail";
import { getSettings } from "~/.server/settings";
import { Icon } from "~/components/icons";
import { pageTitle, useRoot } from "~/components/shell";
import { Notice } from "~/components/ui";
import { gbp } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const [stores, settings] = await Promise.all([listStores(ctx), getSettings(ctx.db)]);
  return { coverage: stores.coverage, storeCount: stores.branches.length, driverFee: settings.driver_fee_pence };
}

export const meta = () => pageTitle("Shop and deliver", "Become a SoConvenient personal shopper and delivery driver: shop customers' lists in store and deliver them locally.");

export default function RecruitDriver() {
  const { coverage, storeCount, driverFee } = useLoaderData<typeof loader>();
  const { user } = useRoot();
  const status = user?.driver ?? null;
  const cta = status
    ? <Link className="btn btn-tangerine btn-l" to="/driver">{status === "approved" ? "Open your shopper portal" : "View your application"}</Link>
    : user
      ? <Link className="btn btn-tangerine btn-l" to="/driver">Start your application</Link>
      : <Link className="btn btn-tangerine btn-l" to="/register?next=%2Fdriver">Create an account to apply</Link>;
  return (
    <div className="theme-shop">
      <section className="wrap hero" style={{ display: "block" }}>
        <div className="stack stack-l" style={{ maxWidth: 760 }}>
          <span className="eyebrow">For personal shoppers and drivers</span>
          <h1 className="display rise">Shop the list. <span style={{ color: "var(--tangerine-deep)" }}>Make someone's day.</span></h1>
          <p className="lede">Pick up a customer's order in store, check anything that's missing with them, and deliver it in the window they chose. One store per order, so every trip is simple.</p>
          <div className="row">{cta}{!user && <Link className="btn btn-secondary btn-l" to="/signin?next=%2Fdriver">I already have an account</Link>}</div>
        </div>
      </section>

      <section className="wrap section-tight">
        <div className="stack stack-l">
          <div className="stack stack-s"><span className="eyebrow">A typical order</span><h2>Three stops, start to finish</h2></div>
          <div className="steps-3">
            <div className="step"><h3>Accept an order</h3><p className="soft">Switch yourself to available and you'll see paid orders near you, with the store, the delivery window and the number of items before you accept.</p></div>
            <div className="step"><h3>Shop it in store</h3><p className="soft">Tick items off as you find them. If something's out of stock or priced differently, suggest a replacement and the customer approves or declines from their phone.</p></div>
            <div className="step"><h3>Deliver and confirm</h3><p className="soft">Record the receipt, head to the address with one tap into your maps app, and mark the order delivered, with a proof photo if you take one.</p></div>
          </div>
        </div>
      </section>

      <section className="wrap section">
        <div className="split">
          <div className="stack">
            <h2>Good to know</h2>
            <ul className="rows">
              {[
                ["pin", "Where we deliver", coverage.length > 0 ? `Orders are delivered to addresses in ${coverage.join(", ")}.` : "The delivery area hasn't been published yet."],
                ["store", "Which stores", storeCount > 0 ? `${storeCount} local ${storeCount === 1 ? "store is" : "stores are"} listed today. Each order is for a single store.` : "No stores are listed yet."],
                ["navigation", "Location is your choice", "Sharing your live location with a customer during a delivery is opt-in, and only ever applies while a delivery is in progress."],
                ["shield", "Approval first", "Our team reviews every application and the documents you upload before any orders are offered to you."],
              ].map(([icon, title, body]) => (
                <li key={title} className="row nowrap-row top" style={{ padding: "14px 0" }}>
                  <Icon name={icon as "pin"} className="muted" />
                  <span><b>{title}</b><br /><span className="soft small">{body}</span></span>
                </li>
              ))}
            </ul>
          </div>
          <div className="stack">
            <h2>Pay</h2>
            {driverFee != null ? (
              <div className="card stack stack-s">
                <span className="display" style={{ fontSize: "2.4rem" }}>{gbp(driverFee)}</span>
                <span className="soft">per delivered order. Your earnings for each order are recorded in your portal as soon as it's delivered.</span>
              </div>
            ) : (
              <Notice icon="info">Pay per delivered order hasn't been confirmed yet. It will be shown here, and in your portal, before any orders are offered. You can apply now and decide once it's published.</Notice>
            )}
            <p className="soft small">Customers pay SoConvenient for their order before you start shopping, and they're only charged for what you actually buy.</p>
          </div>
        </div>
      </section>

      <section className="wrap section-tight" style={{ paddingBottom: 72 }}>
        <div className="band band-ink row between">
          <div className="stack stack-s"><h2>Want to get started?</h2><p className="lede">Tell us where you're based and how you get around.</p></div>
          {cta}
        </div>
      </section>
    </div>
  );
}
