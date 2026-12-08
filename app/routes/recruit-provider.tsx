import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { listCategories } from "~/.server/providers";
import { getSettings } from "~/.server/settings";
import { CategoryIcon, Icon } from "~/components/icons";
import { pageTitle, useRoot } from "~/components/shell";
import { COMMISSION_PERCENT } from "~/shared/pricing";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const [categories, settings] = await Promise.all([listCategories(ctx.db, "service"), getSettings(ctx.db)]);
  return {
    categories: categories.filter((c) => !c.parent_id).map((c) => ({ slug: c.slug, name: c.name, icon: c.icon, regulated: categories.some((x) => (x.id === c.id || x.parent_id === c.id) && x.regulated === 1) })),
    tips: settings.tips_enabled,
  };
}

export const meta = () => pageTitle("Become a provider", "Offer your services to customers across the UK. Set your own prices, choose your own jobs and keep 90% of every job you complete.");

export default function RecruitProvider() {
  const { categories, tips } = useLoaderData<typeof loader>();
  const { user } = useRoot();
  const status = user?.provider ?? null;
  const cta = status
    ? <Link className="btn btn-cobalt btn-l" to="/provider">{status === "approved" ? "Open your provider portal" : "View your application"}</Link>
    : user
      ? <Link className="btn btn-cobalt btn-l" to="/provider">Start your application</Link>
      : <Link className="btn btn-cobalt btn-l" to="/register?next=%2Fprovider">Create an account to apply</Link>;
  return (
    <div className="theme-services">
      <section className="wrap hero" style={{ display: "block" }}>
        <div className="stack stack-l" style={{ maxWidth: 760 }}>
          <span className="eyebrow">For service providers</span>
          <h1 className="display rise">Your trade, your prices, <span style={{ color: "var(--cobalt)" }}>your call.</span></h1>
          <p className="lede">List what you do on SoConvenient and take bookings from customers anywhere you choose to work in the UK. You decide what to charge and which jobs to accept.</p>
          <div className="row">{cta}{!user && <Link className="btn btn-secondary btn-l" to="/signin?next=%2Fprovider">I already have an account</Link>}</div>
        </div>
      </section>

      <section className="wrap section-tight">
        <div className="facts">
          <div className="fact"><b>{100 - COMMISSION_PERCENT}%</b><span className="soft">of your price is yours. SoConvenient keeps a flat {COMMISSION_PERCENT}% commission on completed work, and nothing else.</span></div>
          <div className="fact"><b>£0</b><span className="soft">to join, to list or to stay listed. There are no subscriptions and no fees for leads.</span></div>
          <div className="fact"><b>UK-wide</b><span className="soft">or just your patch. Cover the whole country or name the postcode areas you'll travel to.</span></div>
        </div>
      </section>

      <section className="wrap section">
        <div className="stack stack-l">
          <div className="stack stack-s"><span className="eyebrow">How it works</span><h2>From application to paid</h2></div>
          <div className="steps-3">
            <div className="step"><h3>Apply and get approved</h3><p className="soft">Tell us about you or your company and the categories you work in, and upload your supporting documents. Our team reviews every application, category by category.</p></div>
            <div className="step"><h3>List your services</h3><p className="soft">Set a fixed price, an hourly rate or quote per job. Set your working hours, block out time off and go online when you're free for urgent work.</p></div>
            <div className="step"><h3>Do the job, get paid</h3><p className="soft">Customers pay through SoConvenient before you start. Once the job is completed and confirmed, your share is paid to your bank account through Stripe.</p></div>
          </div>
        </div>
      </section>

      <section className="wrap section-tight">
        <div className="split">
          <div className="stack">
            <h2>What you control</h2>
            <ul className="rows">
              {[
                ["tag", "Your prices", "Fixed, hourly or quoted. You can set a different price for urgent jobs."],
                ["calendar", "Your diary", "Weekly hours and blocked dates. You're never offered a job that clashes with one you've accepted."],
                ["check", "Your jobs", "Accept or decline each request, or switch on automatic acceptance for work that fits your listing."],
                ["pin", "Your area", "The whole UK or the postcode areas you choose."],
              ].map(([icon, title, body]) => (
                <li key={title} className="row nowrap-row top" style={{ padding: "14px 0" }}>
                  <Icon name={icon as "tag"} className="muted" />
                  <span><b>{title}</b><br /><span className="soft small">{body}</span></span>
                </li>
              ))}
            </ul>
          </div>
          <div className="stack">
            <h2>What we ask of you</h2>
            <ul className="rows">
              {[
                ["shield", "Approval before you're listed", "Nobody appears on SoConvenient until our team has approved them. Regulated work needs evidence that you're qualified, and we re-check it when it expires."],
                ["card", "A verified payout account", "Payouts run through Stripe, which verifies your identity and bank details directly. We never see or store your bank details."],
                ["message", "Clear communication", "Quotes and price changes are approved by the customer before any extra is charged. Keep messages inside the booking so there's a record if anything goes wrong."],
                ...(tips ? [["heart", "Tips are yours", "Customers can add an optional tip. All of it goes to you, with no commission."]] : []),
              ].map(([icon, title, body]) => (
                <li key={title} className="row nowrap-row top" style={{ padding: "14px 0" }}>
                  <Icon name={icon as "tag"} className="muted" />
                  <span><b>{title}</b><br /><span className="soft small">{body}</span></span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="wrap section">
        <div className="stack stack-l">
          <div className="stack stack-s"><span className="eyebrow">Categories</span><h2>Work we list</h2><p className="soft">Categories marked with a shield include regulated work that needs evidence of your qualifications.</p></div>
          <div className="grid cols-4">
            {categories.map((c) => (
              <Link key={c.slug} className="cat" to={`/services/${c.slug}`}>
                <span className="ico"><CategoryIcon name={c.icon} /></span>
                <span className="grow" style={{ minWidth: 0 }}>{c.name}</span>
                {c.regulated && <Icon name="shield" size={18} className="muted" aria-label="Includes regulated work" />}
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="wrap section-tight" style={{ paddingBottom: 72 }}>
        <div className="band band-ink row between">
          <div className="stack stack-s"><h2>Ready when you are</h2><p className="lede">Applying takes a few minutes, and you can add supporting documents afterwards.</p></div>
          {cta}
        </div>
      </section>
    </div>
  );
}
