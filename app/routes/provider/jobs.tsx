import { Link, redirect, useLoaderData, useNavigate, type LoaderFunctionArgs } from "react-router";
import { listProviderJobs } from "~/.server/bookings";
import { param, q, userCtx } from "~/.server/load";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { ActionButton, Badge, Empty, FilterTabs, Notice, PageHead, Panel, StatusBadge, useLiveRefresh } from "~/components/ui";
import { durationLabel, fmtDateTime, gbp } from "~/shared/format";
import { JOB_STATUS, priceLabel, respondBy } from "./shared";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  if (ctx.user.provider !== "approved") throw redirect("/provider");
  const past = param(args.request.url, "view") === "past";
  const jobs = await q(listProviderJobs(ctx));
  return { past, offers: past ? [] : jobs.offers, active: past ? [] : jobs.active, history: past ? jobs.past : [], now: jobs.now };
}

export const meta = () => pageTitle("Jobs");

type Data = ReturnType<typeof useLoaderData<typeof loader>>;

const PAYOUT: Record<string, { tone: "green" | "yellow" | "red" | "plain"; text: string }> = {
  transferred: { tone: "green", text: "Paid out" },
  blocked: { tone: "yellow", text: "Payout on hold" },
  reversed: { tone: "red", text: "Payout reversed" },
  none: { tone: "plain", text: "Not paid out" },
};

export default function ProviderJobs() {
  const d = useLoaderData<typeof loader>();
  useLiveRefresh(20_000);
  return (
    <div className="stack stack-l theme-services">
      <PageHead title="Jobs" sub="Offers waiting for your answer, the work you've taken on and your job history." />
      <FilterTabs param="view" options={[{ value: "", label: "Offers and active" }, { value: "past", label: "Past" }]} />
      {d.past ? <History items={d.history} /> : (
        <>
          <section className="stack">
            <h2 style={{ fontSize: "1.25rem" }}>Offers</h2>
            {d.offers.length === 0
              ? <Empty icon="bell" title="No offers right now">New job offers appear here and in your notifications. This page checks for them while it's open.</Empty>
              : <div className="grid cols-2">{d.offers.map((o) => <OfferCard key={o.offer_id} offer={o} now={d.now} />)}</div>}
          </section>
          <Panel title="Active jobs" flush>
            {d.active.length === 0 ? <div className="panel-body"><p className="muted small">Nothing in progress. Jobs you accept stay here until they're completed or cancelled.</p></div> : (
              <div className="rows">
                {d.active.map((j) => (
                  <Link key={j.id} className="rowlink" to={`/provider/jobs/${j.id}`}>
                    <div className="stack stack-s grow">
                      <div className="row row-s"><span className="strong">{j.title ?? "Service booking"}</span>{j.urgent === 1 && <Badge tone="orange">Urgent</Badge>}</div>
                      <span className="small muted">{j.timing === "asap" && ["quote_requested", "quoted", "accepted"].includes(j.status) ? "As soon as possible" : fmtDateTime(j.start_at)} · {j.customer} · {j.area}</span>
                      <div className="row row-s">
                        <StatusBadge status={j.status} labels={JOB_STATUS} />
                        <span className="small muted num">{j.ref}{j.total_pence != null ? ` · ${gbp(j.total_pence)}` : ""}</span>
                      </div>
                    </div>
                    <Icon name="chevron-right" size={18} className="chev" />
                  </Link>
                ))}
              </div>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}

function OfferCard({ offer: o, now }: { offer: Data["offers"][number]; now: number }) {
  const navigate = useNavigate();
  const hourly = o.pricing_type === "hourly";
  return (
    <article className="card stack">
      <div className="stack stack-s">
        <div className="row row-s">
          <Badge tone="blue" dot={false}>{o.pricing_type === "quote" ? "Quote requested" : priceLabel(o.pricing_type, o.unit_price_pence)}</Badge>
          {o.urgent === 1 && <Badge tone="orange">Urgent</Badge>}
        </div>
        <h3>{o.title}</h3>
      </div>
      <dl className="dl">
        <dt>When</dt><dd>{o.timing === "asap" ? "As soon as possible" : fmtDateTime(o.start_at)}</dd>
        {hourly && o.hours_x2 != null && <><dt>Length</dt><dd>{durationLabel(o.hours_x2 * 30)}</dd></>}
        <dt>Area</dt><dd>{o.area} <span className="muted small">— full address shared once you accept</span></dd>
        <dt>Request</dt><dd style={{ whiteSpace: "pre-wrap" }}>{o.description}{o.description.length >= 240 ? "…" : ""}</dd>
      </dl>
      <Notice tone="info" icon="clock">Respond by {respondBy(o.expires_at, now)}. After that the offer moves to the next provider.</Notice>
      <p className="small muted">
        {o.pricing_type === "quote"
          ? "Accepting lets you see the full address and send the customer your price."
          : `Accepting commits you to this job at ${gbp(o.unit_price_pence)}${hourly ? " per hour" : ""}. SoConvenient keeps 10% commission from what the customer pays.`}
      </p>
      <div className="row">
        <ActionButton<{ booking_id?: string }> action="booking.offer" body={{ offer_id: o.offer_id, accept: true }} className="btn btn-cobalt" success="Job accepted."
          onDone={(res) => navigate(`/provider/jobs/${res.booking_id ?? o.booking_id}`)}>Accept job</ActionButton>
        <ActionButton action="booking.offer" body={{ offer_id: o.offer_id, accept: false }} className="btn btn-secondary" confirm="Decline this job? It will be offered to another provider." confirmLabel="Decline">Decline</ActionButton>
        <Link className="btn btn-ghost" to={`/provider/jobs/${o.booking_id}`}>View details</Link>
      </div>
    </article>
  );
}

function History({ items }: { items: Data["history"] }) {
  if (items.length === 0) return <Empty icon="calendar" title="No past jobs yet">Completed and cancelled jobs are kept here.</Empty>;
  return (
    <Panel flush>
      <div className="rows">
        {items.map((j) => {
          const payout = PAYOUT[j.transfer_status];
          return (
            <Link key={j.id} className="rowlink" to={`/provider/jobs/${j.id}`}>
              <div className="stack stack-s grow">
                <span className="strong">{j.title ?? "Service booking"}</span>
                <span className="small muted">{fmtDateTime(j.start_at)} · {j.customer}</span>
                <div className="row row-s">
                  <StatusBadge status={j.status} labels={JOB_STATUS} />
                  {j.status === "completed" && payout && <Badge tone={payout.tone}>{payout.text}</Badge>}
                  <span className="small muted num">{j.ref}{j.total_pence != null ? ` · ${gbp(j.total_pence)}` : ""}</span>
                </div>
              </div>
              <Icon name="chevron-right" size={18} className="chev" />
            </Link>
          );
        })}
      </div>
    </Panel>
  );
}
