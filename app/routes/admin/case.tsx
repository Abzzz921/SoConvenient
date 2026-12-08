import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { emailConfigured } from "~/.server/settings";
import { getCase } from "~/.server/comms";
import { can } from "~/.server/core";
import { q, staffCtx } from "~/.server/load";
import { pageTitle } from "~/components/shell";
import { ActionButton, Notice, PageHead, Panel, StatusBadge, Thread, Timeline, useAction, useLiveRefresh } from "~/components/ui";
import { fmtDateTime } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "support");
  const d = await q(getCase(ctx, args.params.id!));
  return {
    ...d,
    now: ctx.now,
    me: ctx.user.id,
    emailReady: emailConfigured(ctx.env),
    canUsers: can(ctx.user, "users.view"),
    // Only link to the related record when this staff member may open it.
    canEntity: d.case.entity_type === "booking" ? can(ctx.user, "bookings.view") : d.case.entity_type === "order" ? can(ctx.user, "orders.view") : false,
  };
}

export const meta = () => pageTitle("Support case");

// "pending" is stored when staff sent the last message; "open" when the customer did.
const CASE_STATUS: Record<string, string> = { open: "Needs a reply", pending: "Waiting for customer", resolved: "Resolved" };
const EVENTS: Record<string, string> = { opened: "Case opened", assigned: "Assigned", unassigned: "Unassigned", resolved: "Resolved", reopened: "Reopened" };

/** Hand the case to a colleague. Choosing a name assigns it straight away. */
function AssignTo({ caseId, staff }: { caseId: string; staff: { id: string; name: string }[] }) {
  const { run, busy } = useAction();
  return (
    <div className="field">
      <label htmlFor="assign-to">Assign to</label>
      <select id="assign-to" className="select" value="" disabled={busy}
        onChange={(e) => { if (e.target.value) void run("support.update", { id: caseId, action: "assign_to", assign_to: e.target.value }, { success: "Case assigned" }); }}>
        <option value="">Choose a colleague</option>
        {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
    </div>
  );
}

export default function AdminCase() {
  const d = useLoaderData<typeof loader>();
  const c = d.case;
  const resolved = c.status === "resolved";
  useLiveRefresh(20_000, !resolved);
  const guest = c.user_id == null;
  const entityPath = c.entity_type === "booking" ? `/admin/bookings/${c.entity_id}` : `/admin/orders/${c.entity_id}`;
  const colleagues = d.assignable.filter((s) => s.id !== d.me && s.id !== c.assigned_to);
  return (
    <div className="stack stack-l">
      <PageHead back="/admin/support" backLabel="All cases" title={c.subject} sub={`Case ${c.ref}${c.kind === "dispute" ? " · dispute" : ""}`}
        actions={<StatusBadge status={c.status} labels={CASE_STATUS} />} />
      <div className="split">
        <div className="stack stack-l">
          {resolved && (
            <Panel title="Resolution">
              <div className="stack stack-s">
                <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{c.resolution}</p>
                <span className="small muted">Resolved {fmtDateTime(c.resolved_at)}</span>
              </div>
            </Panel>
          )}
          <Panel title="Conversation">
            <div className="stack">
              {guest && (
                <Notice tone={d.emailReady && c.contact_email ? "info" : "warn"}>
                  This person wrote in without an account, so they can't see this conversation on SoConvenient.
                  {!c.contact_email ? " No contact email was recorded, so replies can't reach them."
                    : d.emailReady ? <> Each reply you post here is emailed to {c.contact_email}.</>
                    : <> Email sending isn't configured, so replies posted here aren't delivered. Reply by email to <a className="link" href={`mailto:${c.contact_email}`}>{c.contact_email}</a> and note what you sent below for the record.</>}
                </Notice>
              )}
              <Thread type="case" id={c.id} thread={d.thread} now={d.now} />
            </div>
          </Panel>
        </div>

        <aside className="stack">
          <Panel title="Case">
            <div className="stack">
              <dl className="dl">
                <dt>From</dt>
                <dd>
                  {d.requester
                    ? (d.canUsers ? <Link className="link" to={`/admin/users/${c.user_id}`}>{d.requester.name}</Link> : d.requester.name)
                    : c.contact_name ?? <span className="muted">Unknown</span>}
                  {guest && <span className="muted"> · no account</span>}
                </dd>
                <dt>Email</dt><dd>{d.requester?.email ?? c.contact_email ?? <span className="muted">Not recorded</span>}</dd>
                <dt>About</dt>
                <dd>
                  {c.entity_id && c.entity_type
                    ? <>{c.entity_type === "booking" ? "Booking" : "Order"} {d.canEntity ? <Link className="link" to={entityPath}>{d.entityRef ?? "open record"}</Link> : d.entityRef}</>
                    : <span className="muted">General enquiry</span>}
                </dd>
                <dt>Opened</dt><dd>{fmtDateTime(c.created_at)}</dd>
                <dt>Last activity</dt><dd>{fmtDateTime(c.updated_at)}</dd>
                <dt>Assigned to</dt><dd>{d.assignee ?? <span className="muted">Nobody</span>}</dd>
              </dl>
              <div className="row row-s">
                {c.assigned_to !== d.me && <ActionButton action="support.update" body={{ id: c.id, action: "assign_me" }} className="btn btn-secondary btn-s" success="Case assigned to you">Assign to me</ActionButton>}
                {c.assigned_to != null && <ActionButton action="support.update" body={{ id: c.id, action: "unassign" }} className="btn btn-ghost btn-s" success="Case unassigned">Unassign</ActionButton>}
              </div>
              {colleagues.length > 0 && <AssignTo caseId={c.id} staff={colleagues} />}
              <hr />
              {resolved ? (
                <ActionButton action="support.update" body={{ id: c.id, action: "reopen" }} className="btn btn-secondary" confirm="The case goes back into the open queue." title="Reopen case" success="Case reopened">Reopen case</ActionButton>
              ) : (
                <ActionButton action="support.update" body={{ id: c.id, action: "resolve" }} className="btn" title="Resolve case" success="Case resolved"
                  ask={[{ name: "resolution", label: "How was it resolved?", type: "textarea", required: true, hint: guest ? "Recorded on the case and in the audit log." : "Sent to the customer as a notification and recorded in the audit log." }]}>Resolve case</ActionButton>
              )}
            </div>
          </Panel>
          <Panel title="History">
            <Timeline events={d.events} labels={EVENTS} />
          </Panel>
        </aside>
      </div>
    </div>
  );
}
