import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { getSettings } from "~/.server/settings";
import { pageTitle } from "~/components/shell";
import { gbp } from "~/shared/format";
import { COMMISSION_PERCENT, GENERAL_HIGH_PERCENT, GENERAL_LOW_PERCENT, GENERAL_TIER_PENCE, GROCERY_MARKUP_PERCENT, unitPrice } from "~/shared/pricing";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const s = await getSettings(ctx.db);
  return { groceryFee: s.grocery_fee_pence, generalFee: s.general_fee_pence, groceryMin: s.grocery_min_pence, generalMin: s.general_min_pence, tips: s.tips_enabled, substitutionMinutes: s.substitution_timeout_minutes };
}

export const meta = () => pageTitle("How SoConvenient works", "How booking, shopping, pricing and payment work on SoConvenient, in plain English.");

// Worked examples are calculated with the same pricing code the checkout uses.
const EXAMPLE_GROCERY = 250;
const EXAMPLE_GENERAL = 5000;

export default function About() {
  const d = useLoaderData<typeof loader>();
  return (
    <div className="wrap section-tight" style={{ paddingBottom: 72 }}>
      <div className="stack stack-xl">
        <header className="stack" style={{ maxWidth: 760 }}>
          <span className="eyebrow">How it works</span>
          <h1 className="display">Simple on purpose.</h1>
          <p className="lede">SoConvenient connects you with approved local service providers anywhere in the UK, and with personal shoppers who buy from local stores and deliver to your door. Here is exactly how each part works and what it costs.</p>
        </header>

        <section className="stack stack-l theme-services">
          <h2>Booking a service</h2>
          <div className="steps-3">
            <div className="step"><h3>Choose or be matched</h3><p className="soft">Pick a provider's listing yourself, or describe the job and we offer it to approved, available providers, best match first.</p></div>
            <div className="step"><h3>See the price, then pay</h3><p className="soft">Nothing is charged until a provider has accepted and you choose to pay. Quotes, and any later change to the price, need your approval.</p></div>
            <div className="step"><h3>Confirm it's done</h3><p className="soft">When the provider marks the work complete you confirm it, or tell us if something isn't right. Then you can leave a review.</p></div>
          </div>
          <div className="facts">
            <div className="fact"><b>£0</b><span className="soft">booking fee. You pay the provider's price and nothing on top.</span></div>
            <div className="fact"><b>{COMMISSION_PERCENT}%</b><span className="soft">commission, taken from the provider's price. It's how SoConvenient is paid.</span></div>
            <div className="fact"><b>{d.tips ? "100%" : "No"}</b><span className="soft">{d.tips ? "of any tip goes to your provider. Tips are optional and never added for you." : "subscriptions, memberships or sign-up charges."}</span></div>
          </div>
        </section>

        <section className="stack stack-l theme-shop">
          <h2>Shopping and delivery</h2>
          <div className="steps-3">
            <div className="step"><h3>Fill a basket</h3><p className="soft">Choose a local store and add what you need. Each order is for one store, and you pick a delivery window at checkout.</p></div>
            <div className="step"><h3>Your shopper buys it</h3><p className="soft">If an item is unavailable or costs more in store, your shopper proposes a replacement or the new price. You have {d.substitutionMinutes ?? 10} minutes to decide; with no answer the item is simply removed.</p></div>
            <div className="step"><h3>Delivered to you</h3><p className="soft">You're only charged for what was actually bought. Anything removed or cheaper than expected is refunded to your original payment method.</p></div>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th scope="col">What you pay</th><th scope="col">Groceries</th><th scope="col">Other shops</th></tr></thead>
              <tbody>
                <tr><th scope="row">Service charge on each product</th><td>{GROCERY_MARKUP_PERCENT}% of the store price</td><td>{GENERAL_LOW_PERCENT}% of the first {gbp(GENERAL_TIER_PENCE)} of each product, then {GENERAL_HIGH_PERCENT}% of the rest</td></tr>
                <tr><th scope="row">Worked example</th><td>{gbp(EXAMPLE_GROCERY)} in store is {gbp(unitPrice(EXAMPLE_GROCERY, "grocery"))} here</td><td>{gbp(EXAMPLE_GENERAL)} in store is {gbp(unitPrice(EXAMPLE_GENERAL, "general"))} here</td></tr>
                <tr><th scope="row">Shopping and delivery fee, per order</th><td>{d.groceryFee != null ? gbp(d.groceryFee) : "Not set yet"}</td><td>{d.generalFee != null ? gbp(d.generalFee) : "Not set yet"}</td></tr>
                <tr><th scope="row">Minimum basket</th><td>{d.groceryMin ? gbp(d.groceryMin) : "None"}</td><td>{d.generalMin ? gbp(d.generalMin) : "None"}</td></tr>
              </tbody>
            </table>
          </div>
          <p className="soft small" style={{ maxWidth: "68ch" }}>Prices shown on SoConvenient already include the service charge. Store prices are the prices we last recorded for that branch; if the price at the till is different, your shopper asks you before buying. SoConvenient is independent of the retailers listed and isn't affiliated with or endorsed by them.{(d.groceryFee == null || d.generalFee == null) && " Where a fee isn't set yet, checkout for that kind of store stays closed until it is."}</p>
        </section>

        <section className="stack stack-l theme-request">
          <h2>Trust and safety</h2>
          <div className="grid cols-3">
            <div className="card stack stack-s"><h3>Approved, not just listed</h3><p className="soft">Every provider and shopper is reviewed by our team before they can take work. Regulated trades need evidence of qualification, checked again when it expires.</p></div>
            <div className="card stack stack-s"><h3>Reviews from real jobs</h3><p className="soft">Only a customer with a completed booking can review it. A new provider shows no rating until they've earned one.</p></div>
            <div className="card stack stack-s"><h3>Payments by Stripe</h3><p className="soft">Card details go straight to Stripe and are never stored by SoConvenient. Refunds return to the method you paid with.</p></div>
          </div>
          <div className="row">
            <Link className="btn" to="/services">Browse services</Link>
            <Link className="btn btn-secondary" to="/shop">Browse stores</Link>
            <Link className="btn btn-ghost" to="/policies">Read our policies</Link>
            <Link className="btn btn-ghost" to="/support">Contact support</Link>
          </div>
        </section>
      </div>
    </div>
  );
}
