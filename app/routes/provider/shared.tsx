// Pieces shared by the provider and shopper/driver portals. Client-safe: types and presentation only, no server imports.
import { useState } from "react";
import { useRoot } from "~/components/shell";
import { ActionButton, ActionForm, Badge, Check, Choice, Field, FieldError, Notice, Panel, SelectField, TextareaField, Uploader } from "~/components/ui";
import { fileUrl, fmtDate, fmtShort, fmtTime, gbp, label } from "~/shared/format";

/** The provider's own profile row as stored (see `getProviderWorkspace`). */
export interface ProviderProfile {
  user_id: string; type: "individual" | "company"; display_name: string; legal_name: string; company_number: string | null; bio: string | null; phone: string; business_address: string | null;
  base_postcode: string; uk_wide: number; areas: string[]; status: "pending" | "approved" | "rejected" | "suspended"; review_reason: string | null;
  online: number; avatar_key: string | null;
  stripe_account_id: string | null; stripe_details_submitted: number; stripe_transfers_enabled: number; stripe_payouts_enabled: number;
  submitted_at: number; reviewed_at: number | null;
}

/** Booking statuses worded for the person doing the work. */
export const JOB_STATUS: Record<string, string> = {
  accepted: "Awaiting customer payment",
  confirmed: "Confirmed",
  en_route: "On the way",
  in_progress: "In progress",
  completed: "Completed",
  cancelled: "Cancelled",
  disputed: "Under review",
};

export function priceLabel(pricingType: string, pence: number | null): string {
  if (pricingType === "quote" || pence == null) return "Priced by quote";
  return pricingType === "hourly" ? `${gbp(pence)} per hour` : gbp(pence);
}

/** Used on the application and the profile, so both say the same thing about where this is shown. */
export const ADDRESS_HINT = "Your registered office, or where you run your business from. By law a customer must see this before paying, so it's shown only to customers whose booking you've confirmed.";
export interface ApplicationCategory { id: string; name: string; parent: string | null; regulated: boolean; required_checks: string | null }
export interface ApplicationValues { type: "individual" | "company"; display_name: string; legal_name: string; company_number: string | null; bio: string | null; phone: string; business_address: string | null; base_postcode: string; uk_wide: boolean; areas: string; category_ids: string[] }

/** The provider application fields: used by providers applying and by staff setting a provider up for them. */
export function ProviderFields({ categories, prev, staff = false }: { categories: ApplicationCategory[]; prev?: ApplicationValues | null; staff?: boolean }) {
  const [type, setType] = useState<"individual" | "company">(prev?.type ?? "individual");
  const chosen = new Set(prev?.category_ids ?? []);
  return (
    <>
    <fieldset>
      <legend>Who is applying?</legend>
      <div className="choices">
        <Choice name="type" value="individual" title="An individual" checked={type === "individual"} onChange={() => setType("individual")}>Sole trader or self-employed</Choice>
        <Choice name="type" value="company" title="A company" checked={type === "company"} onChange={() => setType("company")}>A registered business</Choice>
      </div>
    </fieldset>
    <div className="fields-2">
      <Field label="Trading name" name="display_name" maxLength={80} required defaultValue={prev?.display_name ?? ""} />
      <Field label={type === "company" ? "Registered company name" : staff ? "Full legal name" : "Your full legal name"} name="legal_name" maxLength={120} required defaultValue={prev?.legal_name ?? ""} hint="Shown to a customer only once you've confirmed their booking." />
    </div>
    {type === "company" && <Field label="Company registration number" name="company_number" maxLength={20} required defaultValue={prev?.company_number ?? ""} />}
    <div className="fields-2">
      <Field label="Contact phone" name="phone" type="tel" autoComplete="tel" required defaultValue={prev?.phone ?? ""} hint="For our team only. Customers reach you through booking messages." />
      <Field label="Base postcode" name="base_postcode" autoComplete="postal-code" maxLength={10} required defaultValue={prev?.base_postcode ?? ""} hint="Used to find requests near you. Never shown to customers." />
    </div>
    <TextareaField label="Business address" name="business_address" maxLength={250} required autoComplete="street-address" defaultValue={prev?.business_address ?? ""} hint={ADDRESS_HINT} style={{ minHeight: 72 }} />
    <TextareaField label="About you and your work" name="bio" maxLength={1500} defaultValue={prev?.bio ?? ""} hint="Optional. Helps our team review your application and allocate work." />
    <fieldset className="stack stack-s">
      <legend>{staff ? "Where they work" : "Where do you work?"}</legend>
      <Check name="uk_wide" defaultChecked={prev?.uk_wide ?? false}>{staff ? "Takes work anywhere in the UK" : "I can take work anywhere in the UK"}</Check>
      <Field label="Postcode areas you cover" name="areas" maxLength={600} defaultValue={prev?.areas ?? ""} placeholder="RM, IG11, E6" hint="Separate areas with commas. Needed unless you work UK-wide." />
    </fieldset>
    <fieldset>
      <legend>{staff ? "Services to apply for" : "Which services do you want to offer?"}</legend>
      {categories.length === 0 ? <Notice tone="warn">No service categories are open for applications at the moment.</Notice> : (
        <div className="grid cols-2" style={{ "--gap": "12px" } as React.CSSProperties}>
          {categories.map((c) => (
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
    </>
  );
}

/** The real time an offer lapses; includes the date only when it isn't soon. */
export const respondBy = (expiresAt: number, now: number) => (expiresAt - now > 12 * 3_600_000 ? fmtShort(expiresAt) : fmtTime(expiresAt));

export interface DocumentRow { id: string; kind: string; status: string; expires_at: number | null; note: string | null; created_at: number; upload_key: string; filename: string | null }

function DocumentStatus({ doc, now }: { doc: DocumentRow; now: number }) {
  if (doc.expires_at != null && doc.expires_at <= now) return <Badge tone="red">Expired</Badge>;
  if (doc.status === "accepted") return <Badge tone="green">Accepted</Badge>;
  if (doc.status === "rejected") return <Badge tone="red">Not accepted</Badge>;
  return <Badge tone="yellow">Awaiting review</Badge>;
}

/** Compliance documents: what has been uploaded, what staff decided, and a form to add another. */
export function DocumentsPanel({ context, documents, kinds, now, applicationStatus }: { context: "provider" | "driver"; documents: DocumentRow[]; kinds: Record<string, string>; now: number; applicationStatus?: string }) {
  // The uploader keeps its own state, so it is remounted after each successful submission.
  const [round, setRound] = useState(0);
  // The application's status decides what may be withdrawn; where the page doesn't pass it, the session summary has it.
  const session = useRoot().user;
  const status = applicationStatus ?? session?.[context] ?? null;
  // Mirrors the server's rule: never an accepted document; anything else while pending, or a rejected one once approved.
  const removable = (d: DocumentRow) => d.status !== "accepted" && (status === "pending" || (status === "approved" && d.status === "rejected"));
  return (
    <div id="documents">
      <Panel title="Documents" flush>
        {documents.length === 0 ? <div className="panel-body"><p className="muted small">No documents added yet.</p></div> : (
          <ul className="rows">
            {documents.map((d) => (
              <li key={d.id} className="row between top" style={{ padding: "13px 18px" }}>
                <div className="stack stack-s grow">
                  <span className="strong">{kinds[d.kind] ?? label(d.kind)}</span>
                  <span className="small muted">Added {fmtDate(d.created_at)}{d.expires_at != null ? ` · ${d.expires_at <= now ? "Expired" : "Expires"} ${fmtDate(d.expires_at)}` : ""}</span>
                  {d.note && <span className="small soft">Reviewer's note: {d.note}</span>}
                  <a className="link small" href={fileUrl(d.upload_key)} target="_blank" rel="noreferrer">{d.filename ?? "Open file"}</a>
                </div>
                <div className="row row-s">
                  <DocumentStatus doc={d} now={now} />
                  {removable(d) && (
                    <ActionButton action="document.remove" body={{ id: d.id }} className="btn btn-ghost btn-s" title="Remove document" confirmLabel="Remove document"
                      confirm={`${kinds[d.kind] ?? label(d.kind)}: the file is deleted and can't be restored. The record that it was removed is kept.`} success="Document removed.">Remove</ActionButton>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="panel-body rule">
          <ActionForm action="document.add" extra={{ context }} submit="Add document" submitClass="btn btn-secondary" success="Document added. SoConvenient will review it." resetOnDone onDone={() => setRound((n) => n + 1)}>
            <div className="stack stack-s">
              <h4>Add a document</h4>
              <p className="small muted">Uploading a document doesn't verify it: staff review each one and record the outcome here. Only you and the staff who review applications can open them.</p>
            </div>
            <div className="fields-2">
              <SelectField label="Document type" name="kind" defaultValue="" required>
                <option value="" disabled>Choose a type</option>
                {Object.entries(kinds).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
              </SelectField>
              <Field label="Expiry date" name="expires_on" type="date" hint="Only if the document has one." />
            </div>
            <div className="field">
              <span className="label">File</span>
              <Uploader key={round} name="upload_key" purpose="document" pdf label="Choose a file" />
              <FieldError name="upload_key" />
            </div>
          </ActionForm>
        </div>
      </Panel>
    </div>
  );
}
