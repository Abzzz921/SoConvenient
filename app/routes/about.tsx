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
    <div className="wrap section-tight">
      <div className="stack stack-xl">
        <header className="stack">
          <h1>How SoConvenient works</h1>
          <p className="lede">Book an approved local provider for a job, or have a shopper buy your order in store and deliver it. This page sets out how each works and what it costs.</p>
        </header>

        <section className="stack stack-l">
          <div className="sec-head"><h2>Booking a service</h2><Link className="link" to="/services">Browse services</Link></div>
          <div className="steps-3">
            <div className="step"><h3>Tell us what you need</h3><p className="soft">Choose a service and describe the job. Book for now, for later or as an emergency at a price you agree up front, or ask several providers to quote.</p></div>
            <div className="step"><h3>We find the provider</h3><p className="soft">An approved provider confirms they're free, or you choose between quotes. You see who they are and the full price before you pay. Nothing is charged until you do.</p></div>
            <div className="step"><h3>Confirm it's done</h3><p className="soft">When the provider marks the work complete you confirm it, or tell us if something isn't right. Then you can leave a review.</p></div>
          </div>
          <dl className="dl">
            <dt>Who does the work</dt><dd>An independent provider approved by SoConvenient. Their name, business address and any company number are shown before you pay.</dd>
            <dt>Booking fee</dt><dd>None. You pay the provider's price and nothing on top.</dd>
            <dt>Commission</dt><dd>{COMMISSION_PERCENT}%, taken from the provider's price. It's how SoConvenient is paid.</dd>
            <dt>Subscription</dt><dd>None. There are no memberships or sign-up charges.</dd>
            {d.tips && <><dt>Tips</dt><dd>Optional, never added for you, and paid in full to your provider.</dd></>}
          </dl>
        </section>

        <section className="stack stack-l">
          <div className="sec-head"><h2>Shopping and delivery</h2><Link className="link" to="/shop">Browse stores</Link></div>
          <div className="prose">
            <p>Choose a store and fill a basket. Each order is for one store, and you pick a delivery window at checkout.</p>
            <p>If an item is unavailable or costs more in store, your shopper proposes a replacement or the new price. You have {d.substitutionMinutes ?? 10} minutes to decide; with no answer the item is removed.</p>
            <p>You're charged only for what was bought. Anything removed or cheaper than expected is refunded to your original payment method.</p>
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

        <section className="stack stack-l">
          <div className="sec-head"><h2>Checks and payments</h2></div>
          <div className="points">
            <div><h3>Applications are reviewed</h3><p className="soft">Every provider and shopper is reviewed by our team before they can take work. Regulated trades need evidence of qualification, checked again when it expires.</p></div>
            <div><h3>Reviews come from completed bookings</h3><p className="soft">Only a customer with a completed booking can review it. A new provider shows no rating until they have one.</p></div>
            <div><h3>Payments run through Stripe</h3><p className="soft">Card details go to Stripe and are never stored by SoConvenient. Refunds return to the method you paid with.</p></div>
          </div>
          <p className="row row-l"><Link className="link" to="/policies">Read the policies</Link><Link className="link" to="/support">Contact support</Link></p>
        </section>
      </div>
    </div>
  );
}
