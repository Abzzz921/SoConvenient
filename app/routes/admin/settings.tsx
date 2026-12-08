import type { ReactNode } from "react";
import { Link, useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { POLICIES, adminSettings, listPolicies } from "~/.server/admin";
import { q, staffCtx } from "~/.server/load";
import { RETAIL_GATES, SERVICE_GATES, type Readiness } from "~/.server/settings";
import { pageTitle } from "~/components/shell";
import { ActionButton, ActionForm, Badge, Blockers, Check, DialogButton, Field, FilterTabs, MoneyField, Notice, PageHead, Panel, SelectField, TextareaField } from "~/components/ui";
import { fmtShort, gbp, label, penceToInput } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "settings");
  const [settings, policies] = await Promise.all([q(adminSettings(ctx)), listPolicies(ctx.db, true)]);
  return {
    ...settings,
    policies: policies.map((p) => ({ ...p, gate: POLICIES[p.slug].gate as string })),
    // What the server closes when a launch confirmation is withdrawn.
    serviceGates: SERVICE_GATES as string[],
    retailGates: RETAIL_GATES as string[],
  };
}

export const meta = () => pageTitle("Settings and launch");

type Data = Awaited<ReturnType<typeof loader>>;
type Def = Data["defs"][number];
type Policy = Data["policies"][number];

const GROUPS: { group: Def["group"]; title: string; intro: string }[] = [
  { group: "fees", title: "Fees and charges", intro: "Commercial amounts. Nothing is assumed: a fee that isn't set keeps the checkout that needs it closed. Every change needs a reason." },
  { group: "services", title: "Service bookings", intro: "Rules that apply to bookings with providers." },
  { group: "operations", title: "Operations", intro: "Timings and the emergency pause. A timing with a default uses it until you set your own; one marked “Not set” stays off." },
];

// Number settings are minutes, at most 1440, unless the setting's definition says otherwise.
const unitOf = (def: Def): string => ("unit" in def && def.unit) || "minutes";
const maxOf = (def: Def): number => ("max" in def && def.max) || 1440;

/** The server requires an audited reason for launch confirmations, opening switches and fees. */
const needsReason = (def: Def) => def.key.startsWith("gate_") || def.key.endsWith("_live") || def.group === "fees";
const reasonField = (def: Def) => ({ name: "reason", label: needsReason(def) ? "Reason" : "Reason (optional)", type: "textarea", required: needsReason(def), hint: "Recorded in the audit log." }) as const;

export default function AdminSettings() {
  const d = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  const view = sp.get("view") ?? "";
  return (
    <div className="stack stack-l">
      <PageHead title="Settings and launch" />
      <FilterTabs param="view" options={[{ value: "", label: "Launch" }, { value: "settings", label: "Fees and operations" }, { value: "policies", label: "Policy documents" }]} />
      {view === "settings" ? <SettingsView d={d} /> : view === "policies" ? <PoliciesView d={d} /> : <LaunchView d={d} />}
    </div>
  );
}

// Launch ------------------------------------------------------------------------------------------------
function LaunchView({ d }: { d: Data }) {
  const byKey = new Map(d.defs.map((def) => [def.key as string, def]));
  const gates = d.defs.filter((def) => def.key.startsWith("gate_"));
  const servicesLive = byKey.get("services_live");
  const retailLive = byKey.get("retail_live");
  const paused = byKey.get("retail_paused")?.value === true;
  return (
    <>
      <Panel title="Integrations">
        <dl className="dl">
          <dt>Environment</dt><dd>{label(d.env)}</dd>
          <dt>Stripe payments</dt>
          <dd>
            <Badge tone={d.stripe ? "green" : "yellow"}>{d.stripe ? "Credentials configured" : "Not configured"}</Badge>
            <span className="small muted" style={{ display: "block", marginTop: 4 }}>{d.stripe ? "A secret key and a webhook signing secret are present. This does not test them against Stripe." : "The Stripe secret key or webhook signing secret is missing, so no payment can be taken and both checkouts stay closed."}</span>
          </dd>
          <dt>Email</dt>
          <dd>
            <Badge tone={d.email ? "green" : "yellow"}>{d.email ? "Credentials configured" : "Not configured"}</Badge>
            <span className="small muted" style={{ display: "block", marginTop: 4 }}>{d.email ? "An email API key and sender address are present. This does not confirm that messages are being delivered." : "The email API key or sender address is missing, so verification, password-reset and alert emails cannot be sent."}</span>
          </dd>
        </dl>
        <p className="small muted" style={{ marginTop: 16 }}>Credentials are set as deployment secrets, never on this page.</p>
      </Panel>

      <Panel title="Readiness" flush>
        <div className="rows">
          <ReadinessRow title="Service bookings" r={d.services} live={servicesLive?.value === true} />
          <ReadinessRow title="Grocery shopping" r={d.grocery} live={retailLive?.value === true} paused={paused} />
          <ReadinessRow title="General retail shopping" r={d.general} live={retailLive?.value === true} paused={paused} />
        </div>
      </Panel>

      <Panel title="Launch confirmations" flush>
        <div className="panel-body">
          <p className="small muted">Each confirmation is the founder's statement that the matter has been settled outside this system. Confirming one does not create a policy, insurance or tax position — it records that one exists. Withdrawing a confirmation immediately closes the checkouts that depend on it.</p>
        </div>
        <div className="rows rule">
          {gates.map((def) => {
            const policy = d.policies.find((p) => p.gate === def.key);
            const closes = [d.serviceGates.includes(def.key) ? "service bookings" : null, d.retailGates.includes(def.key) ? "shopping checkout" : null].filter(Boolean).join(" and ");
            return (
              <SettingRow key={def.key} def={def}
                note={policy && (
                  <p className="small soft">
                    Can be confirmed only while the “{policy.title}” document is published. That document is currently <b>{policy.published ? "published" : policy.body ? "saved as a draft" : "not written"}</b>.{" "}
                    <Link className="link" to="?view=policies">Policy documents</Link>
                  </p>
                )}>
                <Toggle def={def} on="Confirm" off="Withdraw" disabledOn={Boolean(policy && !policy.published)}
                  confirmOn="Confirm this only once it is genuinely in place. Your name, the time and your reason are recorded."
                  confirmOff={`Withdrawing this confirmation closes ${closes || "the flows that depend on it"} straight away. They stay closed until you confirm it again and reopen them.`} />
              </SettingRow>
            );
          })}
        </div>
      </Panel>

      <Panel title="Open for customers" flush>
        <div className="rows">
          {servicesLive && (
            <SettingRow def={servicesLive} note={!servicesLive.value && !d.services.ok && <div className="stack stack-s"><p className="small soft">Can't be opened until these are resolved:</p><Blockers items={d.services.blockers} /></div>}>
              <Toggle def={servicesLive} on="Open bookings" off="Close bookings" disabledOn={!d.services.ok}
                confirmOn="Customers will be able to book and pay for services with real money from this moment."
                confirmOff="New service bookings and payments stop straight away. Bookings already made are not cancelled." />
            </SettingRow>
          )}
          {retailLive && (
            <SettingRow def={retailLive} note={
              <div className="stack stack-s">
                {!retailLive.value && !d.grocery.ok && <><p className="small soft">Can't be opened until these are resolved:</p><Blockers items={d.grocery.blockers} /></>}
                {!d.general.ok && <p className="small muted">General retail orders stay closed, even with checkout open, until everything listed under “General retail shopping” above is resolved.</p>}
                {paused && <p className="small muted">Shopping orders are currently paused under Fees and operations, which overrides this switch.</p>}
              </div>}>
              <Toggle def={retailLive} on="Open checkout" off="Close checkout" disabledOn={!d.grocery.ok}
                confirmOn="Customers will be able to place and pay for shopping orders with real money from this moment, from every branch with ordering open."
                confirmOff="New shopping orders stop straight away. Orders already placed are not cancelled." />
            </SettingRow>
          )}
        </div>
      </Panel>
    </>
  );
}

function ReadinessRow({ title, r, live, paused }: { title: string; r: Readiness; live: boolean; paused?: boolean }) {
  const open = r.ok && live && !paused;
  return (
    <div className="stack stack-s" style={{ padding: "13px 18px" }}>
      <div className="row between">
        <b>{title}</b>
        <div className="row">
          <Badge tone={open ? "green" : "plain"}>{open ? "Open to customers" : "Closed to customers"}</Badge>
          <Badge tone={r.ok ? "green" : "yellow"}>{r.ok ? "Prerequisites met" : `${r.blockers.length} outstanding`}</Badge>
        </div>
      </div>
      {r.ok
        ? <p className="small muted">{open ? "Every prerequisite is in place and the switch below is on." : paused ? "Every prerequisite is in place, but shopping orders are paused." : "Every prerequisite is in place. It opens when you switch it on below."}</p>
        : <Blockers items={r.blockers} />}
    </div>
  );
}

// Settings ------------------------------------------------------------------------------------------------
function SettingsView({ d }: { d: Data }) {
  return (
    <>
      {GROUPS.map((g) => (
        <Panel key={g.group} title={g.title} flush>
          <div className="panel-body"><p className="small muted">{g.intro}</p></div>
          <div className="rows rule">
            {d.defs.filter((def) => def.group === g.group).map((def) => (
              <SettingRow key={def.key} def={def}>
                {def.type === "bool" ? (
                  def.key === "retail_paused"
                    ? <Toggle def={def} on="Pause orders" off="Resume orders" danger confirmOn="No new shopping orders can be placed until you resume. Orders already placed carry on." confirmOff="Customers can place shopping orders again, provided checkout is open." />
                    : <Toggle def={def} on="Turn on" off="Turn off" />
                ) : (
                  <>
                    <DialogButton label={def.configured ? "Change" : "Set"} title={def.label} className="btn btn-secondary btn-s">{(close) => <ValueForm def={def} onDone={close} />}</DialogButton>
                    {def.configured && (
                      <ActionButton action="admin.setting.update" body={{ key: def.key, unset: true }} className="btn btn-ghost btn-s" title={`Clear “${def.label}”?`}
                        confirm={def.fallback != null ? `The setting returns to its default of ${def.fallback} ${unitOf(def)}.` : "The setting returns to “Not set”. Anything that depends on it stays closed or switched off until it is set again."}
                        confirmLabel={def.fallback != null ? "Use default" : "Clear"} success="Setting cleared." ask={[reasonField(def)]}>{def.fallback != null ? "Use default" : "Clear"}</ActionButton>
                    )}
                  </>
                )}
              </SettingRow>
            ))}
          </div>
        </Panel>
      ))}
    </>
  );
}

function SettingRow({ def, note, children }: { def: Def; note?: ReactNode; children: ReactNode }) {
  return (
    <div className="row between top" style={{ padding: "14px 18px" }}>
      <div className="grow stack stack-s" style={{ minWidth: 220 }}>
        <div className="row"><b>{def.label}</b><Value def={def} /></div>
        <p className="small muted">{def.help}</p>
        {note}
        {def.updated_at != null && <p className="tiny muted">Last changed {fmtShort(def.updated_at)}{def.updated_by ? ` by ${def.updated_by}` : ""}</p>}
      </div>
      <div className="row row-s">{children}</div>
    </div>
  );
}

/** The stored value, or an explicit unset state — never a silent zero. */
function Value({ def }: { def: Def }) {
  const v = def.value;
  if (def.type === "bool") {
    const [yes, no] = def.key.startsWith("gate_") ? ["Confirmed", "Not confirmed"] : def.key.endsWith("_live") ? ["Open", "Closed"] : def.key === "retail_paused" ? ["Paused", "Not paused"] : ["On", "Off"];
    if (v === true) return <Badge tone={def.key === "retail_paused" ? "red" : "green"}>{yes}</Badge>;
    return <Badge tone={def.configured || def.key === "retail_paused" ? "plain" : "yellow"}>{def.configured ? no : `${no} — never set`}</Badge>;
  }
  if (v == null) return <Badge tone="yellow">Not set</Badge>;
  if (def.type === "pence") return <span className="strong num">{gbp(v as number)}</span>;
  if (def.type === "int") return <><span className="strong num">{String(v)} {unitOf(def)}</span>{!def.configured && <span className="small muted">default</span>}</>;
  return <span className="strong">{label(String(v))}</span>;
}

function Toggle({ def, on, off, confirmOn, confirmOff, disabledOn, danger }: { def: Def; on: string; off: string; confirmOn?: string; confirmOff?: string; disabledOn?: boolean; danger?: boolean }) {
  const isOn = def.value === true;
  return (
    <ActionButton action="admin.setting.update" body={{ key: def.key, value: !isOn }} title={`${isOn ? off : on}: ${def.label}`} confirm={isOn ? confirmOff : confirmOn} confirmLabel={isOn ? off : on}
      className={danger ? (isOn ? "btn btn-s" : "btn btn-danger btn-s") : isOn || !def.key.endsWith("_live") ? "btn btn-secondary btn-s" : "btn btn-s"} disabled={!isOn && disabledOn} success="Setting updated." ask={[reasonField(def)]}>
      {isOn ? off : on}
    </ActionButton>
  );
}

function ValueForm({ def, onDone }: { def: Def; onDone: () => void }) {
  return (
    <ActionForm action="admin.setting.update" extra={{ key: def.key }} submit="Save" success="Setting updated." onDone={onDone}>
      <p className="small soft">{def.help}</p>
      {def.type === "pence" && <MoneyField name="value_gbp" label="Amount" required defaultValue={penceToInput(def.value as number | null)} hint="In pounds and pence." />}
      {def.type === "int" && <Field name="value" label={unitOf(def) === "hours" ? "Hours" : "Minutes"} type="number" inputMode="numeric" min={1} max={maxOf(def)} required defaultValue={def.value == null ? undefined : String(def.value)} hint={`Between 1 and ${maxOf(def)}.`} />}
      {def.type === "choice" && (
        <SelectField name="value" label="Decision" required defaultValue={def.value == null ? "" : String(def.value)}>
          <option value="" disabled>Choose</option>
          {(def.choices ?? []).map((c) => <option key={c} value={c}>{label(c)}</option>)}
        </SelectField>
      )}
      <TextareaField name="reason" label={needsReason(def) ? "Reason" : "Reason (optional)"} required={needsReason(def)} maxLength={500} hint="Recorded in the audit log." />
    </ActionForm>
  );
}

// Policy documents ------------------------------------------------------------------------------------------
function PoliciesView({ d }: { d: Data }) {
  return (
    <>
      <Notice>These documents are shown to customers exactly as entered here. SoConvenient does not write, suggest or check legal wording: enter only text the founder has approved. A document left unwritten or unpublished is not shown.</Notice>
      {d.policies.map((p) => <PolicyEditor key={p.slug} p={p} gate={d.defs.find((def) => def.key === p.gate)} />)}
    </>
  );
}

function PolicyEditor({ p, gate }: { p: Policy; gate: Def | undefined }) {
  const relied = gate?.value === true;
  return (
    <Panel title={p.title} actions={<>
      <Badge tone={p.published ? "green" : p.body ? "yellow" : "plain"}>{p.published ? "Published" : p.body ? "Draft — not public" : "Not written"}</Badge>
      {p.published && <Link className="btn btn-ghost btn-s" to={`/policies/${p.slug}`}>View public page</Link>}
    </>}>
      <ActionForm action="admin.policy.save" extra={{ slug: p.slug }} submit="Save document" success={`${p.title} saved.`}>
        <TextareaField name="body" label="Document text" required maxLength={60000} rows={18} defaultValue={p.body ?? ""} hint="Up to 60,000 characters." />
        <Check name="published" defaultChecked={p.published}>Published — show this document to the public</Check>
        <p className="small muted">
          {gate ? <>The launch confirmation “{gate.label}” can be given only while this document is published. </> : null}
          {relied ? "That confirmation currently stands, so the document can be edited but not unpublished until the confirmation is withdrawn." : null}
          {p.updated_at != null ? ` Last saved ${fmtShort(p.updated_at)}.` : ""}
        </p>
      </ActionForm>
    </Panel>
  );
}
