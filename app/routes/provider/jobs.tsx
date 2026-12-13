import { Link, redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listProviderJobs } from "~/.server/bookings";
import { param, q, userCtx } from "~/.server/load";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { Badge, Empty, FilterTabs, Notice, PageHead, Panel, StatusBadge, useLiveRefresh } from "~/components/ui";
import { durationLabel, fmtDateTime, gbp } from "~/shared/format";
import { JOB_STATUS, priceLabel, respondBy } from "./shared";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  if (ctx.user.provider !== "approved") throw redirect("/provider");
  const past = param(args.request.url, "view") === "past";
  const jobs = await q(listProviderJobs(ctx));
  return { past, closed: param(args.request.url, "closed") === "1", offers: past ? [] : jobs.offers, quoted: past ? [] : jobs.quoted, active: past ? [] : jobs.active, history: past ? jobs.past : [], now: jobs.now };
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
    <div className="stack stack-l">
      <PageHead title="Jobs" />
      <FilterTabs param="view" options={[{ value: "", label: "Offers and active" }, { value: "past", label: "Past" }]} />
      {d.closed && <Notice>That request is no longer open to you. It may have expired, been cancelled or gone to another provider.</Notice>}
      {d.past ? <History items={d.history} /> : (
        <>
          <Panel title="Offers" flush>
            {d.offers.length === 0
              ? <div className="panel-body"><p className="muted small">No offers waiting. New offers also arrive as notifications.</p></div>
              : <div className="rows">{d.offers.map((o) => <OfferRow key={o.offer_id} offer={o} now={d.now} />)}</div>}
          </Panel>
          {d.quoted.length > 0 && (
            <Panel title="Quotes sent" flush>
              <div className="rows">
                {d.quoted.map((j) => (
                  <Link key={j.booking_id} className="rowlink" to={`/provider/jobs/${j.booking_id}`}>
                    <div className="stack stack-s grow">
                      <div className="row row-s"><span className="strong">{j.title}</span>{j.urgent === 1 && <Badge tone="orange">Emergency</Badge>}</div>
                      <span className="small muted">{j.timing === "asap" ? "As soon as possible" : fmtDateTime(j.start_at)} · {j.area}</span>
                      <span className="small num">{j.quote_pence != null ? `${gbp(j.quote_pence)} · waiting for the customer` : "Declined. You can send a different price"}</span>
                    </div>
                    <Icon name="chevron-right" size={18} className="chev" />
                  </Link>
                ))}
              </div>
            </Panel>
          )}
          <Panel title="Active jobs" flush>
            {d.active.length === 0 ? <div className="panel-body"><p className="muted small">No active jobs.</p></div> : (
              <div className="rows">
                {d.active.map((j) => (
                  <Link key={j.id} className="rowlink" to={`/provider/jobs/${j.id}`}>
                    <div className="stack stack-s grow">
                      <div className="row row-s"><span className="strong">{j.title ?? "Service booking"}</span>{j.urgent === 1 && <Badge tone="orange">Emergency</Badge>}</div>
                      <span className="small muted">{j.timing === "asap" && j.status === "accepted" ? "As soon as possible" : fmtDateTime(j.start_at)} · {j.customer} · {j.area}</span>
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

function OfferRow({ offer: o, now }: { offer: Data["offers"][number]; now: number }) {
  const hourly = o.pricing_type === "hourly";
  return (
    <article className="stack" style={{ padding: "16px 18px" }}>
      <div className="row between top">
        <h4 className="grow">{o.title}</h4>
        {o.urgent === 1 && <Badge tone="orange">Emergency</Badge>}
      </div>
      <dl className="dl">
        <dt>Respond by</dt><dd className="strong">{respondBy(o.expires_at, now)}</dd>
        <dt>When</dt><dd>{o.timing === "asap" ? "As soon as possible" : fmtDateTime(o.start_at)}</dd>
        {hourly && o.hours_x2 != null && <><dt>Length</dt><dd>{durationLabel(o.hours_x2 * 30)}</dd></>}
        <dt>Price</dt><dd>{o.pricing_type === "quote" ? "Quote requested" : priceLabel(o.pricing_type, o.unit_price_pence)}</dd>
        <dt>Area</dt><dd>{o.area} <span className="muted small">— full address shared once the job is yours</span></dd>
        <dt>Request</dt><dd style={{ whiteSpace: "pre-wrap" }}>{o.description}{o.description.length >= 240 ? "…" : ""}</dd>
      </dl>
      <div><Link className="btn" to={`/provider/jobs/${o.booking_id}`}>{o.pricing_type === "quote" ? "View and quote" : "View and confirm"}</Link></div>
    </article>
  );
}

function History({ items }: { items: Data["history"] }) {
  if (items.length === 0) return <Empty title="No past jobs yet" />;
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
