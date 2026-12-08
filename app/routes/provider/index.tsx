import { useState } from "react";
import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listProviderJobs, providerEarnings } from "~/.server/bookings";
import { q, userCtx } from "~/.server/load";
import { getProviderWorkspace, listCategories, listOwnListings } from "~/.server/providers";
import { stripeConfigured } from "~/.server/settings";
import { Icon, type IconName } from "~/components/icons";
import { pageTitle, useRoot } from "~/components/shell";
import { ActionButton, ActionForm, Badge, Check, Choice, Field, FieldError, Notice, PageHead, Panel, Stat, StatusBadge, TextareaField, useLiveRefresh } from "~/components/ui";
import { fmtDate, fmtDateTime, gbp } from "~/shared/format";
import { JOB_STATUS, priceLabel, respondBy, type ProviderProfile } from "./shared";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  const ws = await q(getProviderWorkspace(ctx));
  const p = ws ? (ws.profile as unknown as ProviderProfile) : null;

  if (!ws || !p || p.status === "rejected") {
    const all = await listCategories(ctx.db, "service", true);
    const byId = new Map(all.map((c) => [c.id, c]));
    // Same rule the server enforces: apply per top-level category, plus any individually regulated subcategory.
    const categories = all
      .filter((c) => c.active === 1 && (c.parent_id === null || (c.regulated === 1 && byId.get(c.parent_id)?.regulated === 0)))
      .map((c) => ({ id: c.id, name: c.name, parent: c.parent_id ? (byId.get(c.parent_id)?.name ?? null) : null, regulated: c.regulated === 1, required_checks: c.required_checks }))
      .sort((a, b) => Number(a.parent != null) - Number(b.parent != null));
    const previous = ws && p
      ? {
          type: p.type, display_name: p.display_name, legal_name: p.legal_name, company_number: p.company_number, bio: p.bio, phone: p.phone, base_postcode: p.base_postcode,
          uk_wide: p.uk_wide === 1, areas: p.areas.join(", "), reason: p.review_reason, category_ids: ws.categories.map((c) => c.category_id),
        }
      : null;
    return { state: "apply" as const, categories, previous };
  }

  if (p.status !== "approved") {
    return {
      state: "status" as const, status: p.status, reason: p.review_reason, submitted_at: p.submitted_at,
      profile: { type: p.type, display_name: p.display_name, legal_name: p.legal_name, company_number: p.company_number, phone: p.phone, base_postcode: p.base_postcode, uk_wide: p.uk_wide === 1, areas: p.areas },
      categories: ws.categories.map((c) => ({ id: c.category_id, name: c.name, status: c.status, regulated: c.regulated === 1, required_checks: c.required_checks })),
      documents: ws.documents.length,
    };
  }

  const [jobs, earnings, listings] = await Promise.all([q(listProviderJobs(ctx)), q(providerEarnings(ctx)), q(listOwnListings(ctx))]);
  return {
    state: "dashboard" as const,
    profile: { display_name: p.display_name, online: p.online === 1, auto_accept: p.auto_accept === 1 },
    offers: jobs.offers, active: jobs.active.slice(0, 6), activeCount: jobs.active.length, quotesNeeded: jobs.active.filter((j) => j.status === "quote_requested").length,
    totals: earnings.totals,
    listings: { total: listings.length, published: listings.filter((l) => l.status === "published").length, hidden: listings.filter((l) => l.status === "published" && !l.category_ok).length, suspended: listings.filter((l) => l.status === "suspended").length },
    workingHours: ws.availability.length,
    categories: {
      approved: ws.categories.filter((c) => c.status === "approved" && (c.expires_at == null || c.expires_at > ctx.now)).length,
      pending: ws.categories.filter((c) => c.status === "pending").length,
      expired: ws.categories.filter((c) => c.status === "approved" && c.expires_at != null && c.expires_at <= ctx.now).length,
    },
    documentsRejected: ws.documents.filter((doc) => doc.status === "rejected").length,
    stripe: { configured: stripeConfigured(ctx.env), started: Boolean(p.stripe_account_id), transfers: p.stripe_transfers_enabled === 1 },
    now: jobs.now,
  };
}

export const meta = () => pageTitle("Provider portal");

function useData() {
  return useLoaderData<typeof loader>();
}
type Data = ReturnType<typeof useData>;

export default function ProviderHome() {
  const d = useData();
  if (d.state === "apply") return <Apply d={d} />;
  if (d.state === "status") return <ApplicationStatus d={d} />;
  return <Dashboard d={d} />;
}

// Application ------------------------------------------------------------------------------------------
function Apply({ d }: { d: Extract<Data, { state: "apply" }> }) {
  const prev = d.previous;
  const [type, setType] = useState<"individual" | "company">(prev?.type ?? "individual");
  const chosen = new Set(prev?.category_ids ?? []);
  return (
    <div className="stack stack-l theme-services">
      <PageHead eyebrow="Provider portal" title={prev ? "Apply again" : "Offer your services"}
        sub="Applying and listing are free. You set your own prices; SoConvenient keeps a flat 10% commission from what customers pay for your work." />
      {prev && (
        <Notice tone="error">
          <b>Your last application wasn't approved.</b>
          {prev.reason ? <> Reason given: {prev.reason}</> : null} You can update your details below and apply again.
        </Notice>
      )}
      <Panel title="Your application">
        <ActionForm action="provider.apply" submit={prev ? "Apply again" : "Submit application"} submitClass="btn btn-cobalt" success="Application submitted." disabled={d.categories.length === 0}>
          <fieldset>
            <legend>Who is applying?</legend>
            <div className="choices">
              <Choice name="type" value="individual" title="An individual" checked={type === "individual"} onChange={() => setType("individual")}>Sole trader or self-employed</Choice>
              <Choice name="type" value="company" title="A company" checked={type === "company"} onChange={() => setType("company")}>A registered business</Choice>
            </div>
          </fieldset>
          <div className="fields-2">
            <Field label="Name shown to customers" name="display_name" maxLength={80} required defaultValue={prev?.display_name ?? ""} />
            <Field label={type === "company" ? "Registered company name" : "Your full legal name"} name="legal_name" maxLength={120} required defaultValue={prev?.legal_name ?? ""} hint="Not shown on your public profile." />
          </div>
          {type === "company" && <Field label="Company registration number" name="company_number" maxLength={20} required defaultValue={prev?.company_number ?? ""} />}
          <div className="fields-2">
            <Field label="Contact phone" name="phone" type="tel" autoComplete="tel" required defaultValue={prev?.phone ?? ""} hint="Shared with a customer only while their booking with you is active." />
            <Field label="Base postcode" name="base_postcode" autoComplete="postal-code" maxLength={10} required defaultValue={prev?.base_postcode ?? ""} hint="Used to find requests near you. Never shown publicly." />
          </div>
          <TextareaField label="About you and your work" name="bio" maxLength={1500} defaultValue={prev?.bio ?? ""} hint="Optional. Shown on your public profile once you're approved." />
          <fieldset className="stack stack-s">
            <legend>Where do you work?</legend>
            <Check name="uk_wide" defaultChecked={prev?.uk_wide ?? false}>I can take work anywhere in the UK</Check>
            <Field label="Postcode areas you cover" name="areas" maxLength={600} defaultValue={prev?.areas ?? ""} placeholder="RM, IG11, E6" hint="Separate areas with commas. Needed unless you work UK-wide." />
          </fieldset>
          <fieldset>
            <legend>Which services do you want to offer?</legend>
            {d.categories.length === 0 ? <Notice tone="warn">No service categories are open for applications at the moment.</Notice> : (
              <div className="grid cols-2" style={{ "--gap": "12px" } as React.CSSProperties}>
                {d.categories.map((c) => (
                  <label key={c.id} className="check">
                    <input type="checkbox" name="category_ids[]" value={c.id} defaultChecked={chosen.has(c.id)} />
                    <span>
                      {c.parent ? `${c.parent} › ${c.name}` : c.name}
                      {c.regulated && <span className="small muted" style={{ display: "block" }}>Regulated{c.required_checks ? ` — checks required: ${c.required_checks}` : " — evidence is checked before approval"}</span>}
                    </span>
                  </label>
                ))}
              </div>
            )}
            <FieldError name="category_ids" />
          </fieldset>
          <p className="small muted">Each category is reviewed separately. After you apply you can upload supporting documents such as ID, insurance and qualifications.</p>
        </ActionForm>
      </Panel>
      <ol className="steps-3">
        <li className="step"><h4>Apply</h4><p className="small soft">Tell us who you are, where you work and what you offer, then add your documents.</p></li>
        <li className="step"><h4>Review</h4><p className="small soft">SoConvenient staff review your application and each category before anything goes live.</p></li>
        <li className="step"><h4>Start working</h4><p className="small soft">Once approved you can publish listings, set your hours and receive job offers.</p></li>
      </ol>
    </div>
  );
}

function ApplicationStatus({ d }: { d: Extract<Data, { state: "status" }> }) {
  const suspended = d.status === "suspended";
  return (
    <div className="stack stack-l theme-services">
      <PageHead eyebrow="Provider portal" title={suspended ? "Account suspended" : "Application under review"}
        actions={<StatusBadge status={d.status} labels={{ pending: "Awaiting review" }} />}
        sub={suspended ? undefined : `Submitted ${fmtDate(d.submitted_at)}. You can't publish listings or receive jobs until SoConvenient approves your application.`} />
      {suspended ? (
        <Notice tone="error">
          <b>SoConvenient has suspended your provider account.</b>
          {d.reason ? <> Reason given: {d.reason}</> : null} Your listings are hidden from customers and you won't be offered new jobs. <Link className="link" to="/support">Contact support</Link> if you'd like this looked at again.
        </Notice>
      ) : (
        <Notice tone="info" icon="file">
          {d.documents === 0
            ? <>You haven't added any documents yet. Reviewers usually need ID and any insurance, licence or qualification evidence for the categories you chose. </>
            : <>{d.documents} document{d.documents === 1 ? "" : "s"} added. </>}
          <Link className="link" to="/provider/profile#documents">{d.documents === 0 ? "Add documents" : "Manage documents"}</Link>
        </Notice>
      )}
      <div className="grid cols-2">
        <Panel title="What you sent">
          <dl className="dl">
            <dt>Applying as</dt><dd>{d.profile.type === "company" ? "A company" : "An individual"}</dd>
            <dt>Public name</dt><dd>{d.profile.display_name}</dd>
            <dt>Legal name</dt><dd>{d.profile.legal_name}</dd>
            {d.profile.company_number && <><dt>Company no.</dt><dd>{d.profile.company_number}</dd></>}
            <dt>Phone</dt><dd>{d.profile.phone}</dd>
            <dt>Base postcode</dt><dd>{d.profile.base_postcode}</dd>
            <dt>Coverage</dt><dd>{d.profile.uk_wide ? "UK-wide" : d.profile.areas.join(", ") || "—"}</dd>
          </dl>
        </Panel>
        <Panel title="Service categories" flush>
          {d.categories.length === 0 ? <div className="panel-body"><p className="muted small">No categories requested.</p></div> : (
            <ul className="rows">
              {d.categories.map((c) => (
                <li key={c.id} className="row between" style={{ padding: "14px 20px" }}>
                  <div className="stack stack-s grow">
                    <span className="strong">{c.name}</span>
                    {c.regulated && <span className="small muted">Regulated{c.required_checks ? ` — checks required: ${c.required_checks}` : ""}</span>}
                  </div>
                  <StatusBadge status={c.status} labels={{ pending: "Awaiting review", rejected: "Not approved" }} />
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      {!suspended && <p className="small muted">We'll send you a notification when there's a decision. You can still edit your public profile and add documents while you wait.</p>}
    </div>
  );
}

// Dashboard --------------------------------------------------------------------------------------------
interface Todo { to: string; icon: IconName; title: string; sub: string }

function Dashboard({ d }: { d: Extract<Data, { state: "dashboard" }> }) {
  useLiveRefresh(20_000);
  const { servicesOpen } = useRoot();
  const { online } = d.profile;

  const todo: Todo[] = [];
  if (d.quotesNeeded > 0) todo.push({ to: "/provider/jobs", icon: "pen", title: `${d.quotesNeeded} customer${d.quotesNeeded === 1 ? " is" : "s are"} waiting for a quote`, sub: "Send your price so they can accept or decline." });
  if (d.categories.approved === 0) todo.push({ to: "/provider/profile", icon: "shield", title: "No approved service category", sub: d.categories.pending > 0 ? "Your category requests are still being reviewed. You can't publish listings until one is approved." : "Request a category on your profile to start listing." });
  if (d.categories.expired > 0) todo.push({ to: "/provider/profile", icon: "alert", title: `${d.categories.expired} category approval${d.categories.expired === 1 ? " has" : "s have"} expired`, sub: "Listings in those categories are hidden until current evidence is reviewed." });
  if (d.documentsRejected > 0) todo.push({ to: "/provider/profile#documents", icon: "file", title: `${d.documentsRejected} document${d.documentsRejected === 1 ? " wasn't" : "s weren't"} accepted`, sub: "Read the reviewer's note and upload a replacement." });
  if (d.listings.suspended > 0) todo.push({ to: "/provider/listings", icon: "alert", title: `${d.listings.suspended} listing${d.listings.suspended === 1 ? " is" : "s are"} suspended`, sub: "Suspended by SoConvenient — see the note on the listing." });
  if (d.listings.hidden > 0) todo.push({ to: "/provider/listings", icon: "eye", title: `${d.listings.hidden} published listing${d.listings.hidden === 1 ? " is" : "s are"} hidden`, sub: "The category approval is missing or has expired." });
  if (d.listings.published === 0 && d.categories.approved > 0) todo.push({ to: "/provider/listings", icon: "list", title: d.listings.total === 0 ? "Create your first listing" : "Publish a listing", sub: "Customers can only find and book published listings." });
  if (d.workingHours === 0) todo.push({ to: "/provider/availability", icon: "clock", title: "Set your working hours", sub: "Scheduled bookings are only matched to you inside your working hours." });
  if (!d.stripe.configured) todo.push({ to: "/provider/earnings", icon: "wallet", title: "Payouts aren't available yet", sub: "SoConvenient hasn't connected its payment account, so Stripe onboarding can't start." });
  else if (!d.stripe.transfers) todo.push({ to: "/provider/earnings", icon: "wallet", title: d.stripe.started ? "Finish Stripe onboarding" : "Set up payouts", sub: "Your share can't be paid out until your Stripe account can receive transfers." });

  return (
    <div className="stack stack-l theme-services">
      <PageHead eyebrow="Provider portal" title={d.profile.display_name}
        actions={<>
          <Badge tone={online ? "green" : "plain"}>{online ? "Online" : "Offline"}</Badge>
          <ActionButton action="provider.flags" body={{ online: !online }} className={online ? "btn btn-secondary btn-s" : "btn btn-cobalt btn-s"} success={online ? "You're now offline." : "You're now online."}>
            <Icon name="power" size={16} />{online ? "Go offline" : "Go online"}
          </ActionButton>
        </>} />
      {!servicesOpen && <Notice tone="warn">Service bookings aren't open on SoConvenient yet, so customers can't book or pay. You can get your listings, hours and payouts ready in the meantime.</Notice>}
      {!online && <Notice icon="power">You're offline, so ASAP and urgent requests aren't offered to you. Scheduled bookings still use your working hours.</Notice>}

      <div className="grid cols-4">
        <Stat value={d.offers.length} label="Job offers waiting" to="/provider/jobs" alert={d.offers.length > 0} />
        <Stat value={d.activeCount} label="Active jobs" to="/provider/jobs" />
        <Stat value={gbp(d.totals.entitlement + d.totals.tips)} label="Your share of paid bookings" to="/provider/earnings" />
        <Stat value={gbp(d.totals.transferred)} label="Paid out to your Stripe account" to="/provider/earnings" />
      </div>

      {d.offers.length > 0 && (
        <Panel title="Job offers" flush actions={<Link className="btn btn-ghost btn-s" to="/provider/jobs">Respond</Link>}>
          <div className="rows">
            {d.offers.map((o) => (
              <Link key={o.offer_id} className="rowlink" to={`/provider/jobs/${o.booking_id}`}>
                <div className="stack stack-s grow">
                  <div className="row row-s"><span className="strong">{o.title}</span>{o.urgent === 1 && <Badge tone="orange">Urgent</Badge>}</div>
                  <span className="small muted">{o.timing === "asap" ? "As soon as possible" : fmtDateTime(o.start_at)} · {o.area} · {priceLabel(o.pricing_type, o.unit_price_pence)}</span>
                  <span className="small strong">Respond by {respondBy(o.expires_at, d.now)}</span>
                </div>
                <Icon name="chevron-right" size={18} className="chev" />
              </Link>
            ))}
          </div>
        </Panel>
      )}

      {todo.length > 0 && (
        <Panel title="Needs your attention" flush>
          <div className="rows">
            {todo.map((t) => (
              <Link key={t.title} className="rowlink" to={t.to}>
                <Icon name={t.icon} />
                <div className="stack stack-s grow"><span className="strong">{t.title}</span><span className="small muted">{t.sub}</span></div>
                <Icon name="chevron-right" size={18} className="chev" />
              </Link>
            ))}
          </div>
        </Panel>
      )}

      <Panel title="Next jobs" flush actions={<Link className="btn btn-ghost btn-s" to="/provider/jobs">All jobs</Link>}>
        {d.active.length === 0 ? <div className="panel-body"><p className="muted small">No active jobs. Accepted and scheduled work appears here.</p></div> : (
          <div className="rows">
            {d.active.map((j) => (
              <Link key={j.id} className="rowlink" to={`/provider/jobs/${j.id}`}>
                <div className="stack stack-s grow">
                  <span className="strong">{j.title ?? "Service booking"}</span>
                  <span className="small muted">{j.timing === "asap" && ["quote_requested", "quoted", "accepted"].includes(j.status) ? "As soon as possible" : fmtDateTime(j.start_at)} · {j.area}</span>
                </div>
                <StatusBadge status={j.status} labels={JOB_STATUS} />
                <Icon name="chevron-right" size={18} className="chev" />
              </Link>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
