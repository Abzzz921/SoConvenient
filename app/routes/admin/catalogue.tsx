import { useState } from "react";
import { Link, useLoaderData, useNavigate, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { can } from "~/.server/core";
import { q, staffCtx } from "~/.server/load";
import { adminCatalogue } from "~/.server/retail";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { ActionButton, ActionForm, Badge, Blockers, Check, DialogButton, Empty, Field, FieldError, FilterTabs, PageHead, Panel, SelectField, TextareaField } from "~/components/ui";
import { WEEKDAYS, fmtShort, minutesLabel } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "catalogue");
  return { ...(await q(adminCatalogue(ctx))), canSettings: can(ctx.user, "settings") };
}

export const meta = () => pageTitle("Stores and catalogue");

type Catalogue = Awaited<ReturnType<typeof adminCatalogue>>;
type Retailer = Catalogue["retailers"][number];
type Branch = Catalogue["branches"][number];
type Slot = Catalogue["slots"][number];

const KIND: Record<string, string> = { grocery: "Grocery", general: "General retail" };
/** Monday first, as staff read a week; stored weekday numbers are unchanged (0 = Sunday). */
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const TIME = { pattern: "([01]?\\d|2[0-3]):[0-5]\\d|24:00", title: "24-hour time as HH:MM. Use 24:00 for midnight at the end of the day.", placeholder: "HH:MM", autoComplete: "off", maxLength: 5 } as const;

export default function AdminCatalogue() {
  const d = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  const view = sp.get("view") ?? "";
  const editing = sp.get("branch");

  if (editing) {
    const branch = editing === "new" ? null : d.branches.find((b) => b.id === editing);
    if (branch === undefined) {
      return (
        <div className="stack stack-l">
          <PageHead title="Branch not found" back="/admin/catalogue" backLabel="Stores and catalogue" />
          <Empty title="This branch doesn't exist" action={<Link className="btn btn-secondary" to="/admin/catalogue">Back to all branches</Link>} />
        </div>
      );
    }
    return <BranchEditor key={editing} branch={branch} retailers={d.retailers} />;
  }

  return (
    <div className="stack stack-l">
      <PageHead title="Stores and catalogue" sub="Customers only see what is published here." />
      <FilterTabs param="view" options={[{ value: "", label: "Stores" }, { value: "area", label: "Delivery area" }, { value: "windows", label: "Delivery windows" }]} />
      {view === "area" ? <Coverage coverage={d.coverage} />
        : view === "windows" ? <Windows slots={d.slots} />
        : <Stores d={d} />}
    </div>
  );
}

// Stores --------------------------------------------------------------------------------------------
function Stores({ d }: { d: Catalogue & { canSettings: boolean } }) {
  return (
    <>
      <Panel title="Checkout readiness" actions={d.canSettings ? <Link className="btn btn-ghost btn-s" to="/admin/settings">Settings and launch</Link> : undefined}>
        <div className="grid cols-2">
          {(["grocery", "general"] as const).map((kind) => {
            const r = d.readiness[kind];
            return (
              <div key={kind} className="stack stack-s">
                <div className="row row-s"><b>{KIND[kind]} checkout</b><Badge tone={r.ok ? "green" : "yellow"}>{r.ok ? "Open" : "Closed"}</Badge></div>
                {r.ok
                  ? <p className="small muted">Every platform prerequisite is met. Each branch still needs "Ordering open" switched on.</p>
                  : <Blockers items={r.blockers} />}
              </div>
            );
          })}
        </div>
      </Panel>

      <Panel title="Retailers" flush actions={<DialogButton label={<><Icon name="plus" size={16} />Add retailer</>} title="Add retailer" className="btn btn-secondary btn-s">{(close) => <RetailerForm onDone={close} />}</DialogButton>}>
        {d.retailers.length === 0 ? (
          <div className="panel-body"><p className="muted small">No retailers yet. Add the shops you buy from on customers' behalf; they are shopping destinations, not partners.</p></div>
        ) : (
          <div className="rows">
            {d.retailers.map((r) => (
              <div key={r.id} className="row between" style={{ padding: "13px 18px" }}>
                <div className="grow stack stack-s" style={{ minWidth: 200 }}>
                  <div className="row row-s"><b>{r.name}</b><Badge tone={r.active ? "green" : "plain"}>{r.active ? "Active" : "Inactive"}</Badge></div>
                  <div className="small muted">{KIND[r.kind] ?? r.kind} pricing · {r.branches} {r.branches === 1 ? "branch" : "branches"}</div>
                  {r.description && <div className="small soft">{r.description}</div>}
                </div>
                <DialogButton label="Edit" title={`Edit ${r.name}`} className="btn btn-ghost btn-s">{(close) => <RetailerForm retailer={r} onDone={close} />}</DialogButton>
              </div>
            ))}
          </div>
        )}
      </Panel>

      <Panel title="Branches" flush actions={d.retailers.length > 0 ? <Link className="btn btn-secondary btn-s" to="?branch=new"><Icon name="plus" size={16} />Add branch</Link> : undefined}>
        {d.branches.length === 0 ? (
          <div className="panel-body">
            <p className="muted small">{d.retailers.length > 0 ? "No branches yet. Add each real store you shop at, with its verified opening hours. Products belong to a branch." : "No branches yet. Add a retailer first."}</p>
          </div>
        ) : (
          <div className="rows">
            {d.branches.map((b) => <BranchRow key={b.id} b={b} />)}
          </div>
        )}
      </Panel>
    </>
  );
}

function BranchRow({ b }: { b: Branch }) {
  const days = Object.keys(b.hours).length;
  return (
    <div className="row between top" style={{ padding: "13px 18px" }}>
      <div className="grow stack stack-s" style={{ minWidth: 220 }}>
        <div className="row row-s">
          <b>{b.name}</b>
          <Badge tone={b.published ? "green" : "plain"}>{b.published ? "Published" : "Not published"}</Badge>
          <Badge tone={b.checkout_enabled ? "green" : "plain"}>{b.checkout_enabled ? "Ordering open" : "Ordering closed"}</Badge>
          {!b.retailer_active && <Badge tone="red">Retailer inactive</Badge>}
        </div>
        <div className="small muted">{b.retailer_name} · {KIND[b.kind] ?? b.kind} · {b.address}, {b.postcode}</div>
        <div className="small muted">
          {days ? `Opening hours recorded for ${days} of 7 days, last checked ${fmtShort(b.hours_checked_at)}` : "Opening hours not recorded"}
          {" · "}{b.products} {b.products === 1 ? "product" : "products"}, {b.published_products} published
        </div>
      </div>
      <div className="row row-s">
        <Link className="btn btn-secondary btn-s" to={`/admin/catalogue/branch/${b.id}`}>Products</Link>
        <Link className="btn btn-ghost btn-s" to={`?branch=${b.id}`}>Edit</Link>
      </div>
    </div>
  );
}

function RetailerForm({ retailer, onDone }: { retailer?: Retailer; onDone: () => void }) {
  return (
    <ActionForm action="admin.retailer.save" extra={{ id: retailer?.id ?? "" }} submit={retailer ? "Save retailer" : "Add retailer"} success={retailer ? "Retailer saved." : "Retailer added."} onDone={onDone}>
      <Field name="name" label="Retailer name" required maxLength={80} defaultValue={retailer?.name} />
      <SelectField name="kind" label="Pricing type" required defaultValue={retailer?.kind ?? ""} hint="Decides which markup rule and which shopping and delivery fee apply to this retailer's products.">
        <option value="" disabled>Choose a type</option>
        <option value="grocery">Grocery</option>
        <option value="general">General retail</option>
      </SelectField>
      <TextareaField name="description" label="Description (optional)" maxLength={500} defaultValue={retailer?.description ?? ""} hint="Factual only. Don't imply a partnership with, or endorsement by, the retailer." />
      <Check name="active" defaultChecked={retailer ? retailer.active === 1 : false}>Active — this retailer's published branches can be shown to customers</Check>
    </ActionForm>
  );
}

// Branch editor ----------------------------------------------------------------------------------------
interface DayState { mode: "unknown" | "open" | "closed"; open: string; close: string }

function dayStates(hours: Branch["hours"] | undefined): DayState[] {
  return WEEKDAYS.map((_, d) => {
    const v = hours?.[String(d)];
    if (v === undefined) return { mode: "unknown", open: "", close: "" };
    if (v === null) return { mode: "closed", open: "", close: "" };
    return { mode: "open", open: minutesLabel(v[0]), close: minutesLabel(v[1]) };
  });
}

function BranchEditor({ branch, retailers }: { branch: Branch | null; retailers: Retailer[] }) {
  const navigate = useNavigate();
  const [days, setDays] = useState<DayState[]>(() => dayStates(branch?.hours));
  const set = (d: number, patch: Partial<DayState>) => setDays((all) => all.map((s, i) => (i === d ? { ...s, ...patch } : s)));
  const hours = () => {
    const out: Record<string, { open?: string; close?: string; closed?: boolean }> = {};
    days.forEach((s, d) => {
      if (s.mode === "closed") out[String(d)] = { closed: true };
      else if (s.mode === "open") out[String(d)] = { open: s.open.trim(), close: s.close.trim() };
    });
    return out;
  };
  return (
    <div className="stack stack-l">
      <PageHead back="/admin/catalogue" backLabel="Stores and catalogue" title={branch ? branch.name : "Add a branch"} sub={branch ? `${branch.retailer_name} · ${KIND[branch.kind] ?? branch.kind}` : undefined}
        actions={branch ? <Link className="btn btn-secondary btn-s" to={`/admin/catalogue/branch/${branch.id}`}>Products</Link> : undefined} />
      {retailers.length === 0 ? (
        <Empty title="Add a retailer first" action={<Link className="btn btn-secondary" to="/admin/catalogue">Back to stores</Link>}>A branch belongs to a retailer.</Empty>
      ) : (
        <Panel title="Branch details">
          <ActionForm<{ id: string }> action="admin.branch.save" extra={{ id: branch?.id ?? "" }} transform={(v) => ({ ...v, hours: hours() })}
            submit={branch ? "Save branch" : "Add branch"} success={branch ? "Branch saved." : "Branch added."} onDone={() => navigate("/admin/catalogue")}
            footer={<Link className="btn btn-ghost" to="/admin/catalogue">Cancel</Link>}>
            <div className="fields-2">
              <SelectField name="retailer_id" label="Retailer" required defaultValue={branch?.retailer_id ?? ""}>
                <option value="" disabled>Choose a retailer</option>
                {retailers.map((r) => <option key={r.id} value={r.id}>{r.name} ({KIND[r.kind] ?? r.kind}){r.active ? "" : " — inactive"}</option>)}
              </SelectField>
              <Field name="name" label="Branch name" required maxLength={100} defaultValue={branch?.name} hint="As customers should see it, including the location." />
            </div>
            <div className="fields-2">
              <Field name="address" label="Street address" required maxLength={250} defaultValue={branch?.address} />
              <Field name="postcode" label="Postcode" required maxLength={10} defaultValue={branch?.postcode} autoCapitalize="characters" hint="The branch's full UK postcode." />
            </div>

            <fieldset>
              <legend>Opening hours</legend>
              <div className="stack stack-s">
                <p className="small muted">Record only hours you have verified for this branch. A day left as "Not recorded" is never assumed open, so no delivery windows are offered on it.</p>
                {WEEK.map((d) => {
                  const s = days[d];
                  return (
                    <div key={d} className="row row-s">
                      <span className="strong small" style={{ width: 92 }}>{WEEKDAYS[d]}</span>
                      <select className="select" aria-label={`${WEEKDAYS[d]} hours`} style={{ width: 176, minHeight: 42, paddingBlock: 6 }} value={s.mode} onChange={(e) => set(d, { mode: e.target.value as DayState["mode"] })}>
                        <option value="unknown">Not recorded</option>
                        <option value="open">Open</option>
                        <option value="closed">Closed all day</option>
                      </select>
                      {s.mode === "open" && (
                        <>
                          <input className="input" aria-label={`${WEEKDAYS[d]} opening time`} style={{ width: 92, minHeight: 42, paddingBlock: 6 }} required {...TIME} value={s.open} onChange={(e) => set(d, { open: e.target.value })} />
                          <span className="small muted">to</span>
                          <input className="input" aria-label={`${WEEKDAYS[d]} closing time`} style={{ width: 92, minHeight: 42, paddingBlock: 6 }} required {...TIME} value={s.close} onChange={(e) => set(d, { close: e.target.value })} />
                        </>
                      )}
                    </div>
                  );
                })}
                <div>
                  <button type="button" className="btn btn-ghost btn-s" onClick={() => setDays((all) => all.map(() => ({ ...all[1] })))}>Copy Monday to every day</button>
                </div>
                <FieldError name="hours" />
              </div>
            </fieldset>
            <Field name="hours_source" label="Where the hours were verified" maxLength={300} defaultValue={branch?.hours_source ?? ""}
              hint="For example the retailer's own store page or the notice at the entrance, and who checked. Required before publishing. Saving this form records now as the time the hours were last checked." />

            <div className="stack stack-s">
              <Check name="published" defaultChecked={branch?.published === 1}>Published — customers can browse this branch and its published products</Check>
              <Check name="checkout_enabled" defaultChecked={branch?.checkout_enabled === 1}>Ordering open — customers can check out from this branch once shopping checkout is open</Check>
              <p className="small muted">A branch can be published only with recorded opening hours and their source, and can take orders only while published.</p>
            </div>
          </ActionForm>
        </Panel>
      )}
    </div>
  );
}

// Delivery area ------------------------------------------------------------------------------------------
function Coverage({ coverage }: { coverage: Catalogue["coverage"] }) {
  const active = coverage.filter((c) => c.active).length;
  return (
    <>
      <Panel title="Add postcode areas">
        <ActionForm action="admin.coverage.save" submit="Add to delivery area" success="Delivery area updated." resetOnDone>
          <div className="fields-2">
            <Field name="outwards" label="Outward codes" required maxLength={1000} autoCapitalize="characters" autoComplete="off" hint="The first half of a postcode. Separate several with spaces or commas — up to 100 at a time." />
            <Field name="note" label="Note (optional)" maxLength={200} hint="For staff, such as why the area was added." />
          </div>
          <p className="small muted">Customers can place a shopping order only when the outward code of their delivery postcode is listed here and active. Add only areas you can genuinely reach in the delivery windows you offer.</p>
        </ActionForm>
      </Panel>
      <Panel title={`Delivery area · ${active} active`} flush>
        {coverage.length === 0 ? (
          <div className="panel-body"><p className="muted small">No delivery area set. Until at least one outward code is added, shopping checkout stays closed for everyone.</p></div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Outward code</th><th>Note</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {coverage.map((c) => (
                  <tr key={c.outward}>
                    <td className="strong num nowrap">{c.outward}</td>
                    <td className="soft">{c.note ?? <span className="muted">—</span>}</td>
                    <td className="nowrap"><Badge tone={c.active ? "green" : "plain"}>{c.active ? "Delivering" : "Removed"}</Badge></td>
                    <td className="right">
                      {c.active
                        ? <ActionButton action="admin.coverage.save" body={{ outwards: c.outward, remove: true }} className="btn btn-danger btn-s" title={`Stop delivering to ${c.outward}?`} confirm={`New orders to ${c.outward} postcodes will be refused at checkout. Orders already placed are not changed.`} confirmLabel="Remove area" success={`${c.outward} removed.`}>Remove</ActionButton>
                        : <ActionButton action="admin.coverage.save" body={{ outwards: c.outward, remove: false }} className="btn btn-secondary btn-s" success={`${c.outward} restored.`}>Restore</ActionButton>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}

// Delivery windows ---------------------------------------------------------------------------------------
function Windows({ slots }: { slots: Slot[] }) {
  const ordered = WEEK.flatMap((d) => slots.filter((s) => s.weekday === d));
  return (
    <Panel title="Delivery windows" flush actions={<DialogButton label={<><Icon name="plus" size={16} />Add windows</>} title="Add delivery windows" className="btn btn-secondary btn-s">{(close) => <SlotCreateForm onDone={close} />}</DialogButton>}>
      <div className="panel-body">
        <p className="small muted">Capacity is the number of orders accepted for a window on any one date, across all branches. A window is offered only on days the branch is recorded as open, and stops taking orders 90 minutes before it starts.</p>
      </div>
      {slots.length === 0 ? (
        <div className="panel-body rule"><p className="muted small">No delivery windows yet. Shopping checkout stays closed until at least one active window has capacity.</p></div>
      ) : (
        <div className="table-wrap rule">
          <table className="table">
            <thead><tr><th>Day</th><th>Window</th><th className="right">Orders per window</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {ordered.map((s) => (
                <tr key={s.id}>
                  <td className="strong">{WEEKDAYS[s.weekday]}</td>
                  <td className="num nowrap">{minutesLabel(s.start_min)}–{minutesLabel(s.end_min)}</td>
                  <td className="right num">{s.capacity}</td>
                  <td className="nowrap">{!s.active ? <Badge>Paused</Badge> : s.capacity > 0 ? <Badge tone="green">Active</Badge> : <Badge tone="yellow">No capacity</Badge>}</td>
                  <td className="right"><DialogButton label="Edit" title={`${WEEKDAYS[s.weekday]} ${minutesLabel(s.start_min)}–${minutesLabel(s.end_min)}`} className="btn btn-ghost btn-s">{(close) => <SlotEditForm slot={s} onDone={close} />}</DialogButton></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function SlotTimes({ slot }: { slot?: Slot }) {
  return (
    <div className="fields-2">
      <Field name="start" label="Starts" required {...TIME} defaultValue={slot ? minutesLabel(slot.start_min) : undefined} />
      <Field name="end" label="Ends" required {...TIME} defaultValue={slot ? minutesLabel(slot.end_min) : undefined} />
    </div>
  );
}

function SlotCreateForm({ onDone }: { onDone: () => void }) {
  return (
    <ActionForm action="admin.slot.save" submit="Add windows" success="Delivery windows added." onDone={onDone}
      // An unticked box is simply absent from a form, and the server reads "absent" as active here, so the choice is always sent.
      transform={(v) => ({ ...v, active: v.active === "on" })}>
      <fieldset>
        <legend>Days</legend>
        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))", gap: 10 }}>
          {WEEK.map((d) => <Check key={d} name="weekdays[]" value={d}>{WEEKDAYS[d]}</Check>)}
        </div>
        <FieldError name="weekdays" />
      </fieldset>
      <SlotTimes />
      <Field name="capacity" label="Orders per window" type="number" inputMode="numeric" min={0} max={500} required hint="How many orders you can shop and deliver in this window on one date." />
      <Check name="active" defaultChecked>Active — offer these windows to customers</Check>
      <p className="small muted">One window is created for each day you tick.</p>
    </ActionForm>
  );
}

function SlotEditForm({ slot, onDone }: { slot: Slot; onDone: () => void }) {
  return (
    <ActionForm action="admin.slot.save" extra={{ id: slot.id }} submit="Save window" success="Delivery window saved." onDone={onDone}>
      {/* Sent as a one-entry list: the server moves the window to that day. */}
      <SelectField name="weekdays[]" label="Day" defaultValue={String(slot.weekday)}>
        {WEEK.map((d) => <option key={d} value={d}>{WEEKDAYS[d]}</option>)}
      </SelectField>
      <SlotTimes slot={slot} />
      <Field name="capacity" label="Orders per window" type="number" inputMode="numeric" min={0} max={500} required defaultValue={slot.capacity} />
      <Check name="active" defaultChecked={slot.active === 1}>Active — offer this window to customers</Check>
      <p className="small muted">Changes apply to new orders only. Orders already placed keep the window they were booked into.</p>
    </ActionForm>
  );
}
