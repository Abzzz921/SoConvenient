import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { listStores } from "~/.server/retail";
import { getSettings } from "~/.server/settings";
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
  const cta = (className: string) => status
    ? <Link className={className} to="/driver">{status === "approved" ? "Open your shopper portal" : "View your application"}</Link>
    : user
      ? <Link className={className} to="/driver">Start your application</Link>
      : <Link className={className} to="/register?next=%2Fdriver">Create an account to apply</Link>;
  return (
    <div className="wrap section-tight">
      <div className="stack stack-xl">
        <header className="stack stack-l">
          <div className="stack">
            <h1>Shop and deliver</h1>
            <p className="lede">Buy a customer's order in store, check anything that's missing with them, and deliver it in the window they chose. Each order is for one store.</p>
          </div>
          <div className="row row-l">{cta("btn")}{!user && <Link className="link" to="/signin?next=%2Fdriver">I already have an account</Link>}</div>
        </header>

        <section className="stack stack-l">
          <div className="sec-head"><h2>A typical order</h2></div>
          <div className="steps-3">
            <div className="step"><h3>Accept an order</h3><p className="soft">Switch yourself to available and you'll see paid orders near you, with the store, the delivery window and the number of items before you accept.</p></div>
            <div className="step"><h3>Shop it in store</h3><p className="soft">Tick items off as you find them. If something's out of stock or priced differently, suggest a replacement and the customer approves or declines from their phone.</p></div>
            <div className="step"><h3>Deliver and confirm</h3><p className="soft">Record the receipt, open directions to the address in your maps app, and mark the order delivered with a proof photo or a note of who received it.</p></div>
          </div>
        </section>

        <div className="split">
          <section className="stack stack-s">
            <h2>Good to know</h2>
            <ul className="rows">
              {[
                ["Where we deliver", coverage.length > 0 ? `Orders are delivered to addresses in ${coverage.join(", ")}.` : "The delivery area hasn't been published yet."],
                ["Which stores", storeCount > 0 ? `${storeCount} local ${storeCount === 1 ? "store is" : "stores are"} listed today. Each order is for a single store.` : "No stores are listed yet."],
                ["Location is your choice", "Sharing your live location with a customer is opt-in, and only applies while a delivery is in progress."],
                ["Approval first", "Our team reviews every application and the documents you upload before any orders are offered to you."],
              ].map(([title, body]) => <li key={title} style={{ padding: "12px 0" }}><b>{title}</b><br /><span className="soft small">{body}</span></li>)}
            </ul>
          </section>
          <section className="stack">
            <h2>Pay</h2>
            {driverFee != null ? (
              <p><span className="strong num" style={{ fontSize: "1.5rem", letterSpacing: "-0.02em" }}>{gbp(driverFee)}</span> <span className="soft">per delivered order, recorded in your portal as soon as it's delivered.</span></p>
            ) : (
              <Notice icon="info">Pay per delivered order hasn't been confirmed yet. It will be shown here, and in your portal, before any orders are offered. You can apply now and decide once it's published.</Notice>
            )}
            <p className="soft small">Customers pay SoConvenient for their order before you start shopping, and they're only charged for what you actually buy.</p>
          </section>
        </div>

        <div className="row between rule" style={{ paddingTop: 24 }}>
          <p className="soft">To apply, tell us where you're based and how you get around.</p>
          {cta("btn btn-secondary")}
        </div>
      </div>
    </div>
  );
}
