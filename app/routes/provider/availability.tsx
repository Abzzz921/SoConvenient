import { useState } from "react";
import { redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { q, userCtx } from "~/.server/load";
import { getProviderWorkspace } from "~/.server/providers";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { ActionButton, ActionForm, Badge, Field, PageHead, Panel } from "~/components/ui";
import { WEEKDAYS, fmtDateTime, londonParts, londonToMs, minutesLabel, parseMinutes } from "~/shared/format";
import type { ProviderProfile } from "./shared";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  if (ctx.user.provider !== "approved") throw redirect("/provider");
  const ws = await q(getProviderWorkspace(ctx));
  if (!ws) throw redirect("/provider");
  const p = ws.profile as unknown as ProviderProfile;
  return { online: p.online === 1, autoAccept: p.auto_accept === 1, availability: ws.availability, blocks: ws.blocks, today: londonParts(ctx.now).date };
}

export const meta = () => pageTitle("Availability");

type Data = ReturnType<typeof useLoaderData<typeof loader>>;

export default function ProviderAvailability() {
  const d = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l theme-services">
      <PageHead title="Availability" sub="When you can be matched with work. All times are UK time." />
      <div className="grid cols-2">
        <Switch title="Online now" on={d.online} onLabel="Online" offLabel="Offline" field="online"
          turnOn="Go online" turnOff="Go offline" doneOn="You're now online." doneOff="You're now offline.">
          ASAP and urgent requests are only offered to providers who are online. Scheduled bookings use your working hours whether or not you're online.
        </Switch>
        <Switch title="Auto-accept" on={d.autoAccept} onLabel="On" offLabel="Off" field="auto_accept"
          turnOn="Turn on" turnOff="Turn off" doneOn="Auto-accept is on." doneOff="Auto-accept is off.">
          When on, a job you're eligible for is accepted for you as soon as it's offered, without waiting for your answer. Off unless you turn it on.
        </Switch>
      </div>
      <Panel title="Working hours">
        <HoursEditor initial={d.availability} />
      </Panel>
      <Panel title="Time off">
        <div className="stack stack-l">
          <p className="soft small">You won't be offered jobs that overlap a time-off block. Bookings you've already accepted aren't affected.</p>
          {d.blocks.length === 0 ? <p className="muted small">No time off coming up.</p> : (
            <ul className="rows">
              {d.blocks.map((b) => (
                <li key={b.id} className="row between" style={{ padding: "12px 0" }}>
                  <div className="stack stack-s grow">
                    <span className="strong">{fmtDateTime(b.start_at)} – {fmtDateTime(b.end_at)}</span>
                    {b.note && <span className="small muted">{b.note}</span>}
                  </div>
                  <ActionButton action="provider.block.remove" body={{ id: b.id }} className="btn btn-ghost btn-s" success="Time off removed."><Icon name="trash" size={16} />Remove</ActionButton>
                </li>
              ))}
            </ul>
          )}
          <div className="card card-flat">
            <ActionForm action="provider.block.add" submit="Add time off" submitClass="btn btn-secondary" success="Time off added." resetOnDone
              transform={(v) => ({ start_at: toMs(v.start_date, v.start_time), end_at: toMs(v.end_date, v.end_time), note: v.note })}>
              <h4>Add time off</h4>
              <div className="fields-2">
                <Field label="From (date)" name="start_date" type="date" min={d.today} required />
                <Field label="From (time)" name="start_time" type="time" defaultValue="09:00" required />
                <Field label="Until (date)" name="end_date" type="date" min={d.today} required />
                <Field label="Until (time)" name="end_time" type="time" defaultValue="17:00" required />
              </div>
              <Field label="Note (optional)" name="note" maxLength={200} hint="Only you see this." />
            </ActionForm>
          </div>
        </div>
      </Panel>
    </div>
  );
}

/** London wall-clock date and time to an instant. Undefined (rejected by the server) when either part is missing. */
function toMs(date: unknown, time: unknown): number | undefined {
  const minutes = typeof time === "string" ? parseMinutes(time) : null;
  if (typeof date !== "string" || minutes == null) return undefined;
  return londonToMs(date, minutes) ?? undefined;
}

function Switch({ title, on, onLabel, offLabel, field, turnOn, turnOff, doneOn, doneOff, children }: {
  title: string; on: boolean; onLabel: string; offLabel: string; field: "online" | "auto_accept"; turnOn: string; turnOff: string; doneOn: string; doneOff: string; children: React.ReactNode;
}) {
  return (
    <section className="card stack">
      <div className="row between">
        <h3>{title}</h3>
        <Badge tone={on ? "green" : "plain"}>{on ? onLabel : offLabel}</Badge>
      </div>
      <p className="soft small">{children}</p>
      <div className="row">
        <ActionButton action="provider.flags" body={{ [field]: !on }} className={on ? "btn btn-secondary" : "btn btn-cobalt"} success={on ? doneOff : doneOn}>
          {field === "online" && <Icon name="power" size={18} />}{on ? turnOff : turnOn}
        </ActionButton>
      </div>
    </section>
  );
}

// Weekly hours -------------------------------------------------------------------------------------------
interface Interval { start: string; end: string }
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Monday first; weekday numbers stay 0 = Sunday … 6 = Saturday
const MAX_PER_DAY = 3; // 7 × 3 = the 21 intervals the server accepts

function problem(day: Interval[]): string | null {
  const spans: [number, number][] = [];
  for (const i of day) {
    const s = parseMinutes(i.start);
    const e = parseMinutes(i.end);
    if (s == null || e == null) return "Enter both a start and an end time.";
    if (e <= s) return "The end time must be after the start time.";
    if (spans.some(([s2, e2]) => s2 < e && e2 > s)) return "Hours on the same day can't overlap.";
    spans.push([s, e]);
  }
  return null;
}

const fingerprint = (list: { weekday: number; start: string; end: string }[]) => list.map((h) => `${h.weekday} ${h.start} ${h.end}`).sort().join("|");

function HoursEditor({ initial }: { initial: Data["availability"] }) {
  const [days, setDays] = useState<Interval[][]>(() =>
    WEEKDAYS.map((_, wd) => initial.filter((a) => a.weekday === wd).map((a) => ({ start: minutesLabel(a.start_min), end: minutesLabel(Math.min(a.end_min, 1439)) }))));
  const update = (wd: number, next: Interval[]) => setDays((prev) => prev.map((day, i) => (i === wd ? next : day)));
  const problems = days.map(problem);
  const hours = days.flatMap((day, weekday) => day.map((i) => ({ weekday, start: i.start, end: i.end })));
  const saved = initial.map((a) => ({ weekday: a.weekday, start: minutesLabel(a.start_min), end: minutesLabel(Math.min(a.end_min, 1439)) }));
  const dirty = fingerprint(hours) !== fingerprint(saved);

  return (
    <ActionForm action="provider.availability" submit="Save working hours" submitClass="btn btn-cobalt" success="Working hours saved." disabled={problems.some(Boolean)}
      transform={() => ({ hours })} footer={dirty ? <span className="small muted">You have unsaved changes.</span> : undefined}>
      <p className="soft small">Scheduled bookings are only matched to you when the whole job fits inside one of these periods. For work past midnight, end one day at 23:59 and start the next at 00:00.</p>
      <div className="rows">
        {DAY_ORDER.map((wd) => {
          const day = days[wd];
          const name = WEEKDAYS[wd];
          return (
            <div key={wd} role="group" aria-label={name} className="row top" style={{ padding: "14px 0" }}>
              <div className="strong" style={{ flex: "0 0 104px", paddingTop: day.length ? 12 : 8 }}>{name}</div>
              <div className="stack stack-s" style={{ flex: "1 1 240px", minWidth: 0 }}>
                {day.length === 0 && <span className="muted small" style={{ paddingTop: 10 }}>Not working</span>}
                {day.map((interval, i) => (
                  <div key={i} className="row row-s nowrap-row">
                    <input className="input grow" type="time" aria-label={`${name} start`} value={interval.start} onChange={(e) => update(wd, day.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))} />
                    <span className="muted small">to</span>
                    <input className="input grow" type="time" aria-label={`${name} end`} value={interval.end} onChange={(e) => update(wd, day.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))} />
                    <button type="button" className="btn btn-ghost btn-icon" aria-label={`Remove ${name} hours`} onClick={() => update(wd, day.filter((_, j) => j !== i))}><Icon name="x" size={18} /></button>
                  </div>
                ))}
                {problems[wd] && <span className="form-error" role="alert">{problems[wd]}</span>}
                {day.length < MAX_PER_DAY && (
                  <div>
                    <button type="button" className="btn btn-ghost btn-s" onClick={() => update(wd, [...day, day.length ? { start: "", end: "" } : { start: "09:00", end: "17:00" }])}>
                      <Icon name="plus" size={16} />{day.length ? "Add another period" : "Add hours"}
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {hours.length === 0 && <p className="small muted">With no working hours saved, you won't be matched with scheduled bookings.</p>}
    </ActionForm>
  );
}
