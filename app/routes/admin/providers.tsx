// Staff provider finder: who could do a service in an area at a given time, with prices and contact details to phone them.
import { Form, Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { staffFindProviders } from "~/.server/bookings";
import { AppError, can } from "~/.server/core";
import { param, staffCtx } from "~/.server/load";
import { listCategories } from "~/.server/providers";
import { pageTitle } from "~/components/shell";
import { Badge, Empty, Field, Notice, PageHead, Panel, SelectField } from "~/components/ui";
import { fmtDateTime, gbp, londonParts } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "bookings.view");
  const url = new URL(args.request.url);
  const f = { category: param(url, "category"), postcode: param(url, "postcode"), date: param(url, "date"), time: param(url, "time") };
  const all = await listCategories(ctx.db, "service");
  const names = new Map(all.map((c) => [c.id, c.name]));
  const categories = all.map((c) => ({ id: c.id, name: c.parent_id ? `${names.get(c.parent_id) ?? ""} — ${c.name}` : c.name, top: c.parent_id == null }))
    .sort((a, b) => a.name.localeCompare(b.name));
  let result: Awaited<ReturnType<typeof staffFindProviders>> | null = null;
  let error: string | null = null;
  if (f.category && f.postcode) {
    try {
      result = await staffFindProviders(ctx, { category_id: f.category, postcode: f.postcode, date: f.date, time: f.time });
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      error = e.message;
    }
  }
  return { f, categories, result, error, today: londonParts(ctx.now).date, canApplications: can(ctx.user, "applications") };
}

export const meta = () => pageTitle("Find providers");

const price = (l: { pricing_type: string; price_pence: number | null }) =>
  l.pricing_type === "quote" || l.price_pence == null ? "By quote" : `${gbp(l.price_pence)}${l.pricing_type === "hourly" ? " an hour" : ""}`;

export default function FindProviders() {
  const { f, categories, result, error, today, canApplications } = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l">
      <PageHead title="Find providers" sub="Approved providers who cover an area for a service and have nothing booked or blocked at that time." />
      <Panel>
        <Form method="get" className="form">
          <div className="fields-2">
            <SelectField name="category" label="Service" defaultValue={f.category ?? ""} required>
              <option value="" disabled>Choose a service</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </SelectField>
            <Field name="postcode" label="Job postcode" defaultValue={f.postcode ?? ""} maxLength={10} required />
            <Field name="date" label="Date (optional)" type="date" min={today} defaultValue={f.date ?? ""} hint="Leave empty to check who is free now." />
            <Field name="time" label="Start time" type="time" step={900} defaultValue={f.time ?? ""} hint="UK time. Needed with a date." />
          </div>
          <div className="row"><button className="btn">Search</button></div>
        </Form>
      </Panel>

      {error && <Notice tone="warn">{error}</Notice>}
      {result && (
        result.providers.length === 0 ? (
          <Empty title="No provider found">Nobody approved for this service covers {result.postcode} and is free {result.timing === "asap" ? "now" : `at ${fmtDateTime(result.startAt)}`}.</Empty>
        ) : (
          <>
          {!result.canContact && <p className="small muted">Phone numbers and email addresses are shown only to operations staff and administrators.</p>}
          <Panel title={`${result.providers.length} provider${result.providers.length === 1 ? "" : "s"} for ${result.postcode}, ${result.timing === "asap" ? "now" : fmtDateTime(result.startAt)}`} flush>
            <div className="rows">
              {result.providers.map((p) => (
                <div key={p.provider_id} className="row top between" style={{ padding: "14px 18px" }}>
                  <div className="stack stack-s grow" style={{ minWidth: 220 }}>
                    <div className="row row-s">
                      {canApplications ? <Link className="strong" to={`/admin/applications/provider/${p.provider_id}`}>{p.display_name}</Link> : <span className="strong">{p.display_name}</span>}
                      <Badge tone={p.available ? "green" : "plain"}>{p.available ? (result.timing === "asap" ? "Online now" : "In working hours") : (result.timing === "asap" ? "Offline" : "Outside working hours")}</Badge>
                    </div>
                    <span className="small muted">
                      {[p.miles != null ? `${p.miles.toFixed(1)} miles in a straight line` : null, p.rating != null ? `rated ${p.rating.toFixed(1)}` : "no reviews yet", `${p.completed} completed job${p.completed === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}
                    </span>
                    <ul className="small soft" style={{ margin: 0, paddingLeft: 18 }}>
                      {p.listings.map((l) => <li key={l.id}>{l.title}: {price(l)}{l.urgent_available ? ` · emergencies${l.urgent_price_pence ? ` ${gbp(l.urgent_price_pence)}` : ""}` : ""}</li>)}
                    </ul>
                  </div>
                  <div className="stack stack-s small right">
                    {p.phone && <a className="link" href={`tel:${p.phone.replace(/[^0-9+]/g, "")}`}>{p.phone}</a>}
                    {p.email && <a className="link" href={`mailto:${p.email}`}>{p.email}</a>}
                  </div>
                </div>
              ))}
            </div>
          </Panel>
          </>
        )
      )}
      <p className="small muted">To offer a request to someone listed here, open the booking: providers who are eligible for it appear under staff tools, where you can offer it, ask for quotes or record a quote they give you.</p>
    </div>
  );
}
