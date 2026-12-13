import { useState } from "react";
import { data, Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { getApplication } from "~/.server/admin";
import { can } from "~/.server/core";
import { q, staffCtx } from "~/.server/load";
import { DOCUMENT_KINDS } from "~/.server/providers";
import { pageTitle } from "~/components/shell";
import { ActionButton, ActionForm, Badge, DialogButton, Field, FieldError, FileLinks, Notice, PageHead, Panel, SelectField, StatusBadge, TextareaField, Timeline, Uploader, type AskField } from "~/components/ui";
import { fmtDate, fmtDateTime, fmtShort, label } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "applications");
  const kind = args.params.kind;
  if (kind !== "provider" && kind !== "driver") throw data({ message: "Not found." }, { status: 404 });
  const id = args.params.id!;
  const a = await q(getApplication(ctx, kind, id));
  // The profile row differs by kind, so pick out the fields this page shows instead of sending the whole record.
  const p: Record<string, unknown> = a.profile;
  const str = (k: string) => (typeof p[k] === "string" && p[k] !== "" ? (p[k] as string) : null);
  const num = (k: string) => (typeof p[k] === "number" ? (p[k] as number) : null);
  return {
    kind, id,
    profile: {
      status: a.profile.status, areas: a.profile.areas,
      display_name: str("display_name"), legal_name: str("legal_name"), type: str("type"), company_number: str("company_number"), bio: str("bio"),
      phone: str("phone"), business_address: str("business_address"), base_postcode: str("base_postcode"), uk_wide: num("uk_wide") === 1,
      review_reason: str("review_reason"), reviewed_at: num("reviewed_at"), submitted_at: num("submitted_at"),
      online: num("online") === 1,
      stripe: { connected: str("stripe_account_id") != null, details: num("stripe_details_submitted") === 1, transfers: num("stripe_transfers_enabled") === 1, payouts: num("stripe_payouts_enabled") === 1 },
      vehicle: str("vehicle"), checks_expire_at: num("checks_expire_at"), available: num("available") === 1, staff_shopper: num("is_staff_shopper") === 1,
      payout_hold_reason: str("payout_hold_reason"), payout_hold_at: num("payout_hold_at"), payout_hold_by: str("payout_hold_by"),
    },
    user: a.user, invited: a.invited, documents: a.documents, removedDocuments: a.removedDocuments, categories: a.categories, listings: a.listings, history: a.history, now: a.now,
    docKinds: DOCUMENT_KINDS[kind],
    canFinance: can(ctx.user, "finance"),
    canUsers: can(ctx.user, "users.view"),
    canListings: can(ctx.user, "catalogue"),
  };
}

export const meta = () => pageTitle("Application");

type Data = ReturnType<typeof useLoaderData<typeof loader>>;

const AUDIT_LABELS: Record<string, string> = {
  "provider.approve": "Application approved", "provider.reject": "Application rejected", "provider.suspend": "Provider suspended", "provider.reinstate": "Provider reinstated",
  "provider.category_review": "Category eligibility reviewed", "document.review": "Document reviewed", "document.remove": "Document removed by the applicant",
  "provider.payout_hold": "Payouts put on hold", "provider.payout_release": "Payout hold released",
  "driver.approve": "Application approved", "driver.reject": "Application rejected", "driver.suspend": "Shopper/driver suspended", "driver.reinstate": "Shopper/driver reinstated",
  "driver.provision_staff": "Provisioned as staff shopper",
  "provider.create": "Account set up by SoConvenient", "provider.invite": "Invitation sent", "document.add": "Document filed by SoConvenient",
};
const auditLabel = (action: string) => AUDIT_LABELS[action] ?? action.replace(/[._]/g, " ");

/** Expiry dates are stored as the end of that day in UTC, so the UTC date is the date staff entered. */
const dateInput = (ms: number | null, now: number) => (ms != null && ms > now ? new Date(ms).toISOString().slice(0, 10) : "");

function Expiry({ at, now }: { at: number | null; now: number }) {
  if (at == null) return <span className="muted">No expiry recorded</span>;
  return at <= now ? <Badge tone="red">Expired {fmtDate(at)}</Badge> : <span>Valid until {fmtDate(at)}</span>;
}

function Decision({ d }: { d: Data }) {
  const provider = d.kind === "provider";
  const action = provider ? "admin.provider.review" : "admin.driver.review";
  const status = d.profile.status;
  const reason: AskField = { name: "reason", label: "Reason", type: "textarea", required: true, hint: "Sent to the applicant and recorded in the audit log." };
  const checks: AskField[] = provider ? [] : [{
    name: "checks_expire_on", label: "Checks valid until", type: "date", defaultValue: dateInput(d.profile.checks_expire_at, d.now),
    hint: "Optional. After this date the person can't be offered or accept orders until it is renewed. Leave blank for no expiry.",
  }];
  const body = (act: string) => ({ user_id: d.id, action: act });
  const who = provider ? "provider" : "shopper/driver";
  const pendingDocs = d.documents.filter((x) => x.status === "submitted").length;
  return (
    <Panel title="Decision" actions={<StatusBadge status={status} />}>
      <div className="stack">
        {d.profile.review_reason && (
          <div className="stack stack-s">
            <span className="label">Last decision{d.profile.reviewed_at ? ` · ${fmtShort(d.profile.reviewed_at)}` : ""}</span>
            <p className="soft" style={{ whiteSpace: "pre-wrap" }}>{d.profile.review_reason}</p>
          </div>
        )}
        {status === "pending" && pendingDocs > 0 && <Notice tone="warn">{pendingDocs} submitted {pendingDocs === 1 ? "document has" : "documents have"} not been reviewed yet.</Notice>}
        {status === "pending" && d.documents.length === 0 && <Notice tone="warn">No documents have been uploaded with this application.</Notice>}
        {d.user.status !== "active" && <Notice tone="warn">The underlying user account is {d.user.status}.</Notice>}
        <div className="row">
          {(status === "pending" || status === "rejected") && (
            <ActionButton action={action} body={body("approve")} ask={[reason, ...checks]} className="btn" title="Approve application"
              confirm={provider ? "The provider can then publish listings in categories you have approved below." : "The person can then go available and take shopping orders."} success="Application approved">Approve</ActionButton>
          )}
          {status === "pending" && (
            <ActionButton action={action} body={body("reject")} ask={[reason]} className="btn btn-danger" title="Reject application" success="Application rejected">Reject</ActionButton>
          )}
          {status === "approved" && (
            <ActionButton action={action} body={body("suspend")} ask={[reason]} className="btn btn-danger" title={`Suspend ${who}`}
              confirm={provider ? "The provider is taken offline and any job offers waiting on them are withdrawn." : "The person is made unavailable and any order offers waiting on them are withdrawn."} success="Suspended">Suspend</ActionButton>
          )}
          {status === "suspended" && (
            <ActionButton action={action} body={body("reinstate")} ask={[reason, ...checks]} className="btn" title={`Reinstate ${who}`} success="Reinstated">Reinstate</ActionButton>
          )}
        </div>
      </div>
    </Panel>
  );
}

function Documents({ d }: { d: Data }) {
  return (
    <Panel title="Documents" flush>
      {d.documents.length === 0 ? <div className="panel-body"><p className="muted small">{d.removedDocuments.length > 0 ? "No documents are currently held." : "No documents have been uploaded."}</p></div> : (
        <div className="rows">
          {d.documents.map((doc) => (
            <div key={doc.id} className="row top" style={{ padding: "14px 18px" }}>
              <FileLinks keys={[{ key: doc.upload_key, filename: doc.filename }]} />
              <div className="grow stack stack-s" style={{ minWidth: 180 }}>
                <div className="row row-s">
                  <span className="strong">{d.docKinds[doc.kind] ?? label(doc.kind)}</span>
                  <StatusBadge status={doc.status} labels={{ submitted: "To review", accepted: "Accepted", rejected: "Rejected" }} />
                </div>
                <div className="small muted">Uploaded {fmtShort(doc.created_at)}{doc.filename ? ` · ${doc.filename}` : ""}</div>
                <div className="small"><Expiry at={doc.expires_at} now={d.now} /></div>
                {doc.note && <p className="small soft" style={{ whiteSpace: "pre-wrap" }}>Note: {doc.note}</p>}
                <div className="row row-s">
                  {doc.status !== "accepted" && (
                    <ActionButton action="admin.document.review" body={{ id: doc.id, status: "accepted" }} className="btn btn-secondary btn-s" title="Accept document"
                      ask={[{ name: "note", label: "Note", type: "textarea", hint: "Optional. What you checked, for the audit log." }]} success="Document accepted">Accept</ActionButton>
                  )}
                  {doc.status !== "rejected" && (
                    <ActionButton action="admin.document.review" body={{ id: doc.id, status: "rejected" }} className="btn btn-danger btn-s" title="Reject document"
                      ask={[{ name: "note", label: "Why it was rejected", type: "textarea", required: true, hint: "Sent to the applicant so they can replace it." }]} success="Document rejected">Reject</ActionButton>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {d.kind === "provider" && <StaffDocument d={d} />}
      {d.removedDocuments.length > 0 && (
        <div className="panel-body rule stack stack-s">
          <span className="label">Removed by the applicant</span>
          <p className="small muted">The files were deleted. The records and any reviewer's notes are kept.</p>
          <ul className="stack stack-s">
            {d.removedDocuments.map((doc) => (
              <li key={doc.id} className="small">
                <span>{d.docKinds[doc.kind] ?? label(doc.kind)}</span>
                <span className="muted"> · {REMOVED_STATUS[doc.status] ?? label(doc.status)} · removed {fmtShort(doc.removed_at)}</span>
                {doc.note && <div className="soft" style={{ whiteSpace: "pre-wrap" }}>Note: {doc.note}</div>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

/** A document the provider sent to SoConvenient directly (by email or in person), filed for review like any other. */
function StaffDocument({ d }: { d: Data }) {
  const [round, setRound] = useState(0);
  return (
    <div className="panel-body rule">
      <DialogButton label="File a document for this provider" title="File a document" className="btn btn-secondary btn-s">
        {(close) => (
          <ActionForm action="admin.document.add" extra={{ user_id: d.id }} submit="File document" success="Document filed. Review it below." onDone={() => { setRound((n) => n + 1); close(); }}>
            <p className="small muted">Use this for a document the provider sent us directly. It is added to their profile, they're told, and it still needs your review.</p>
            <div className="fields-2">
              <SelectField label="Document type" name="kind" defaultValue="" required>
                <option value="" disabled>Choose a type</option>
                {Object.entries(d.docKinds).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
              </SelectField>
              <Field label="Expiry date" name="expires_on" type="date" hint="Only if the document has one." />
            </div>
            <div className="field">
              <span className="label">File</span>
              <Uploader key={round} name="upload_key" purpose="document" pdf label="Choose a file" />
              <FieldError name="upload_key" />
            </div>
            <TextareaField name="note" label="How it was received (optional)" maxLength={500} hint="Recorded in the audit log." />
          </ActionForm>
        )}
      </DialogButton>
    </div>
  );
}

const REMOVED_STATUS: Record<string, string> = { submitted: "not reviewed", rejected: "rejected", accepted: "accepted" };

/** Staff hold on every transfer to this provider. Anyone reviewing the application sees it; only finance staff can change it. */
function PayoutHold({ d }: { d: Data }) {
  const p = d.profile;
  const held = p.payout_hold_reason != null;
  // The audit entry that placed the hold names who did it.
  const by = held ? d.history.find((h) => h.action === "provider.payout_hold")?.actor ?? null : null;
  const reason: AskField = { name: "reason", label: "Reason", type: "textarea", required: true, hint: "Sent to the provider and recorded in the audit log." };
  return (
    <Panel title="Payouts">
      <div className="stack">
        {held ? (
          <dl className="dl">
            <dt>Status</dt><dd>On hold</dd>
            <dt>Reason</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.payout_hold_reason}</dd>
            {p.payout_hold_at != null && <><dt>Since</dt><dd>{fmtDateTime(p.payout_hold_at)}</dd></>}
            {p.payout_hold_by && (d.canUsers || by) && (
              <>
                <dt>Held by</dt>
                <dd>{d.canUsers ? <Link className="link" to={`/admin/users/${p.payout_hold_by}`}>{by ?? "Staff record"}</Link> : by}</dd>
              </>
            )}
          </dl>
        ) : <p className="small muted">Payouts to this provider are not on hold.</p>}
        {!d.canFinance ? <p className="small muted">Only finance staff can hold or release payouts.</p>
          : held ? (
            <div>
              <ActionButton action="admin.provider.payoutHold" body={{ user_id: d.id, hold: false }} ask={[reason]} title="Release payout hold"
                confirm="Held transfers are attempted again. Each booking must still meet every other transfer requirement." success="Payout hold released">Release hold</ActionButton>
            </div>
          ) : (
            <div>
              <ActionButton action="admin.provider.payoutHold" body={{ user_id: d.id, hold: true }} ask={[reason]} className="btn btn-danger" title="Hold payouts"
                confirm="No transfers are made to this provider until the hold is released." success="Payouts on hold">Hold payouts</ActionButton>
            </div>
          )}
      </div>
    </Panel>
  );
}

function Categories({ d }: { d: Data }) {
  return (
    <Panel title="Category eligibility" flush={d.categories.length > 0}>
      {d.categories.length === 0 ? <p className="muted small">This provider has not requested any categories.</p> : (
        <div className="rows">
          {d.categories.map((c) => (
            <div key={c.category_id} className="row top between" style={{ padding: "14px 18px" }}>
              <div className="grow stack stack-s" style={{ minWidth: 200 }}>
                <div className="row row-s">
                  <span className="strong">{c.name}</span>
                  <StatusBadge status={c.status} labels={{ pending: "To review" }} />
                  {c.regulated === 1 && <span className="small muted">Regulated</span>}
                </div>
                {c.required_checks && <p className="small soft">Required checks: {c.required_checks}</p>}
                {c.status === "approved" && <div className="small"><Expiry at={c.expires_at} now={d.now} /></div>}
                {c.note && <p className="small muted" style={{ whiteSpace: "pre-wrap" }}>Note: {c.note}</p>}
              </div>
              <DialogButton label="Review" className="btn btn-secondary btn-s" title={`Review: ${c.name}`}>
                {(close) => (
                  <ActionForm action="admin.provider.category" extra={{ user_id: d.id, category_id: c.category_id }} onDone={close} success="Category eligibility saved" submit="Save decision" footer={<button type="button" className="btn btn-ghost" onClick={close}>Cancel</button>}>
                    {c.required_checks && <Notice tone="info">Required checks: {c.required_checks}</Notice>}
                    <SelectField label="Decision" name="status" defaultValue={c.status === "pending" ? "" : c.status} required>
                      <option value="" disabled>Choose a decision</option>
                      <option value="approved">Approved</option>
                      <option value="rejected">Not approved</option>
                      <option value="pending">Back to review</option>
                    </SelectField>
                    <Field label="Evidence valid until" name="expires_on" type="date" defaultValue={dateInput(c.expires_at, d.now)}
                      hint={c.regulated === 1 ? "Required for regulated categories. Eligibility lapses after this date." : "Optional. Eligibility lapses after this date."} />
                    <TextareaField label="Note" name="note" defaultValue={c.note ?? ""}
                      hint={c.regulated === 1 ? "Required for regulated categories: describe the evidence you reviewed. The provider sees this note." : "Optional. The provider sees this note."} />
                  </ActionForm>
                )}
              </DialogButton>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

export default function AdminApplication() {
  const d = useLoaderData<typeof loader>();
  const p = d.profile;
  const provider = d.kind === "provider";
  const name = (provider ? p.display_name : p.legal_name) ?? d.user.name;
  return (
    <div className="stack stack-l">
      <PageHead back={`/admin/applications?kind=${d.kind}`} backLabel="All applications" title={name}
        sub={`${provider ? "Service provider application" : "Shopper/driver application"}${p.staff_shopper ? " · staff shopper" : ""}`}
        actions={<StatusBadge status={p.status} />} />
      <div className="split">
        <div className="stack stack-l">
          <Decision d={d} />

          <Panel title="Application">
            <dl className="dl">
              {provider && <><dt>Trading name</dt><dd>{p.display_name}</dd></>}
              <dt>Legal name</dt><dd>{p.legal_name}</dd>
              {provider && <><dt>Applying as</dt><dd>{p.type ? label(p.type) : "—"}</dd></>}
              {provider && p.company_number && <><dt>Company number</dt><dd>{p.company_number}</dd></>}
              <dt>Phone</dt><dd>{p.phone}</dd>
              {provider && <><dt>Business address</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.business_address ?? <span className="muted">Not given. Can't be matched until it is</span>}</dd></>}
              <dt>Base postcode</dt><dd>{p.base_postcode}</dd>
              <dt>Service area</dt>
              <dd>
                {provider && p.uk_wide ? "UK-wide" : p.areas.length > 0 ? p.areas.join(", ") : <span className="muted">None given</span>}
              </dd>
              {!provider && <><dt>Vehicle</dt><dd>{p.vehicle ?? <span className="muted">Not given</span>}</dd></>}
              {!provider && <><dt>Checks</dt><dd><Expiry at={p.checks_expire_at} now={d.now} /></dd></>}
              {!provider && <><dt>Availability</dt><dd>{p.available ? "Available for orders now" : "Not available"}</dd></>}
              {provider && <><dt>About</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.bio ?? <span className="muted">Not provided</span>}</dd></>}
              {provider && <><dt>Working status</dt><dd>{p.online ? "Online" : "Offline"}</dd></>}
              {provider && (
                <>
                  <dt>Stripe account</dt>
                  <dd>
                    {!p.stripe.connected ? <span className="muted">Not connected</span> : (
                      <span className="row row-s">
                        <Badge tone={p.stripe.details ? "green" : "yellow"}>{p.stripe.details ? "Details submitted" : "Details incomplete"}</Badge>
                        <Badge tone={p.stripe.transfers ? "green" : "yellow"}>{p.stripe.transfers ? "Transfers enabled" : "Transfers not enabled"}</Badge>
                        <Badge tone={p.stripe.payouts ? "green" : "yellow"}>{p.stripe.payouts ? "Payouts enabled" : "Payouts not enabled"}</Badge>
                      </span>
                    )}
                  </dd>
                </>
              )}
              <dt>Submitted</dt><dd>{fmtDateTime(p.submitted_at)}</dd>
            </dl>
          </Panel>

          <p className="small muted">Accepting a document or approving a category records your own review of the evidence. It is not third-party verification, so describe what you checked.</p>
          <Documents d={d} />
          {provider && <Categories d={d} />}

          {provider && (
            <Panel title="Listings" flush={d.listings.length > 0}
              actions={d.canListings && d.listings.length > 0 && p.display_name ? <Link className="btn btn-ghost btn-s" to={`/admin/listings?q=${encodeURIComponent(p.display_name)}`}>Moderate listings</Link> : undefined}>
              {d.listings.length === 0 ? <p className="muted small">No listings created yet.</p> : (
                <div className="rows">
                  {d.listings.map((l) => (
                    <div key={l.id} className="row between" style={{ padding: "12px 18px" }}>
                      <span className="grow" style={{ minWidth: 160 }}>{l.title}</span>
                      <StatusBadge status={l.status} />
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          )}
        </div>

        <aside className="stack">
          <Panel title="Account">
            <div className="stack">
              <dl className="dl">
                <dt>Name</dt><dd>{d.user.name}</dd>
                <dt>Email</dt><dd>{d.user.email}</dd>
                <dt>Phone</dt><dd>{d.user.phone ?? <span className="muted">Not provided</span>}</dd>
                <dt>Account</dt><dd><StatusBadge status={d.user.status} /></dd>
                <dt>Joined</dt><dd>{fmtDate(d.user.created_at)}</dd>
              </dl>
              {d.invited && (
                <div className="stack stack-s">
                  <Notice tone="info">Set up by SoConvenient. The provider hasn't chosen a password yet, so they can't sign in until they use their invitation link.</Notice>
                  <div><ActionButton action="admin.provider.invite" body={{ user_id: d.id }} className="btn btn-secondary btn-s" success="Invitation sent.">Send a new invitation</ActionButton></div>
                </div>
              )}
              {d.canUsers && <div><Link className="btn btn-secondary btn-s" to={`/admin/users/${d.id}`}>Open user record</Link></div>}
            </div>
          </Panel>
          {provider && <PayoutHold d={d} />}
          <Panel title="Review history">
            <Timeline events={[...d.history].reverse().map((h) => ({ type: auditLabel(h.action), note: h.reason, created_at: h.created_at, actor: h.actor }))} />
          </Panel>
        </aside>
      </div>
    </div>
  );
}
