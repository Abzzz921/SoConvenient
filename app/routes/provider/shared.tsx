// Pieces shared by the provider and shopper/driver portals. Client-safe: types and presentation only, no server imports.
import { useState } from "react";
import { useRoot } from "~/components/shell";
import { ActionButton, ActionForm, Badge, Field, FieldError, Panel, SelectField, Uploader } from "~/components/ui";
import { fileUrl, fmtDate, fmtShort, fmtTime, gbp, label } from "~/shared/format";

/** The provider's own profile row as stored (see `getProviderWorkspace`). */
export interface ProviderProfile {
  user_id: string; type: "individual" | "company"; display_name: string; legal_name: string; company_number: string | null; bio: string | null; phone: string;
  base_postcode: string; uk_wide: number; areas: string[]; status: "pending" | "approved" | "rejected" | "suspended"; review_reason: string | null;
  online: number; auto_accept: number; avatar_key: string | null;
  stripe_account_id: string | null; stripe_details_submitted: number; stripe_transfers_enabled: number; stripe_payouts_enabled: number;
  submitted_at: number; reviewed_at: number | null;
}

/** Booking statuses worded for the person doing the work. */
export const JOB_STATUS: Record<string, string> = {
  quote_requested: "Quote needed",
  quoted: "Quote sent",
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
