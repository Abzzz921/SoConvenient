import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { listCategories } from "~/.server/providers";
import { getSettings } from "~/.server/settings";
import { CategoryIcon } from "~/components/icons";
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
  const cta = (className: string) => status
    ? <Link className={className} to="/provider">{status === "approved" ? "Open your provider portal" : "View your application"}</Link>
    : user
      ? <Link className={className} to="/provider">Start your application</Link>
      : <Link className={className} to="/register?next=%2Fprovider">Create an account to apply</Link>;
  const control = [
    ["Your prices", "Fixed, hourly or quoted. You can set a different price for urgent jobs."],
    ["Your diary", "Weekly hours and blocked dates. You're never offered a job that clashes with one you've accepted."],
    ["Your jobs", "Accept or decline each request, or switch on automatic acceptance for work that fits your listing."],
    ["Your area", "The whole UK or the postcode areas you choose."],
  ];
  const asked = [
    ["Approval before you're listed", "Nobody appears on SoConvenient until our team has approved them. Regulated work needs evidence that you're qualified, and we re-check it when it expires."],
    ["A payout account with Stripe", "Payouts run through Stripe, which checks your identity and bank details directly. We never see or store your bank details."],
    ["Prices agreed in the booking", "Quotes and price changes are approved by the customer before any extra is charged. Keep messages inside the booking so there's a record if anything goes wrong."],
    ...(tips ? [["Tips are yours", "Customers can add an optional tip. All of it goes to you, with no commission."]] : []),
  ];
  const list = (items: string[][]) => (
    <ul className="rows">
      {items.map(([title, body]) => <li key={title} style={{ padding: "12px 0" }}><b>{title}</b><br /><span className="soft small">{body}</span></li>)}
    </ul>
  );
  return (
    <div className="wrap section-tight">
      <div className="stack stack-xl">
        <header className="stack stack-l">
          <div className="stack">
            <h1>Become a provider</h1>
            <p className="lede">List your services and take bookings from customers wherever you choose to work in the UK. You set the prices and decide which jobs to accept.</p>
          </div>
          <div className="row row-l">{cta("btn")}{!user && <Link className="link" to="/signin?next=%2Fprovider">I already have an account</Link>}</div>
        </header>

        <div className="facts">
          <div className="fact"><b>{100 - COMMISSION_PERCENT}% of your price</b><span className="soft">SoConvenient keeps a flat {COMMISSION_PERCENT}% commission on completed work, and nothing else.</span></div>
          <div className="fact"><b>No fee to join or list</b><span className="soft">There are no subscriptions and no fees for leads.</span></div>
          <div className="fact"><b>UK-wide or your own patch</b><span className="soft">Cover the whole country or name the postcode areas you'll travel to.</span></div>
        </div>

        <section className="stack">
          <div className="sec-head"><h2>From application to paid</h2></div>
          <ol className="stack soft" style={{ listStyle: "decimal", paddingLeft: "1.2em", maxWidth: "68ch" }}>
            <li><b>Apply.</b> Tell us about you or your company and the categories you work in, and upload your supporting documents. Our team reviews every application, category by category.</li>
            <li><b>List your services.</b> Set a fixed price, an hourly rate or quote per job. Set your working hours, block out time off and go online when you're free for urgent work.</li>
            <li><b>Do the job and get paid.</b> Customers pay through SoConvenient before you start. Once the job is completed and confirmed, your share is paid to your bank account through Stripe.</li>
          </ol>
        </section>

        <div className="grid cols-2" style={{ columnGap: "clamp(24px, 5vw, 64px)", rowGap: 40 }}>
          <section className="stack stack-s"><h2>What you control</h2>{list(control)}</section>
          <section className="stack stack-s"><h2>What we ask of you</h2>{list(asked)}</section>
        </div>

        <section className="stack">
          <div className="sec-head"><h2>Categories</h2><span className="small muted">Regulated work needs evidence of your qualifications.</span></div>
          <div className="catlist">
            {categories.map((c) => (
              <Link key={c.slug} className="cat" to={`/services/${c.slug}`}>
                <span className="ico"><CategoryIcon name={c.icon} /></span>
                <span className="grow">{c.name}{c.regulated && <small>Includes regulated work</small>}</span>
              </Link>
            ))}
          </div>
        </section>

        <div className="row between rule" style={{ paddingTop: 24 }}>
          <p className="soft">Applying takes a few minutes, and you can add supporting documents afterwards.</p>
          {cta("btn btn-secondary")}
        </div>
      </div>
    </div>
  );
}
