import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { getRequest } from "~/.server/comms";
import { can } from "~/.server/core";
import { q, staffCtx } from "~/.server/load";
import { pageTitle } from "~/components/shell";
import { ActionButton, Badge, FileLinks, Notice, PageHead, Panel, StatusBadge, Thread, useLiveRefresh, type AskField } from "~/components/ui";
import { fmtDateTime } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "requests");
  const d = await q(getRequest(ctx, args.params.id!));
  return { ...d, now: ctx.now, canUsers: can(ctx.user, "users.view") };
}

export const meta = () => pageTitle("Custom request");

const STATUS: Record<string, string> = { new: "New", info_requested: "Information requested", approved: "Approved for follow-up", declined: "Declined" };
const KIND: Record<string, string> = { service: "A service", product: "A product", other: "Something else" };

const note = (label: string, hint: string): AskField[] => [{ name: "note", label, type: "textarea", required: true, hint }];

export default function AdminRequest() {
  const d = useLoaderData<typeof loader>();
  const r = d.request;
  useLiveRefresh(20_000);
  const decide = (status: string) => ({ id: r.id, status });
  return (
    <div className="stack stack-l theme-request">
      <PageHead back="/admin/requests" backLabel="All requests" eyebrow={`Request ${r.ref}`} title={r.title} actions={<StatusBadge status={r.status} labels={STATUS} />} />
      <div className="split">
        <div className="stack stack-l">
          <Panel title="What the customer asked for">
            <div className="stack">
              <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{r.description}</p>
              {d.attachments.length > 0 && (
                <div className="stack stack-s">
                  <span className="label">Attachments</span>
                  <FileLinks keys={d.attachments.map((a) => ({ key: a.key, filename: a.filename }))} />
                </div>
              )}
              <dl className="dl">
                <dt>Looking for</dt><dd>{KIND[r.kind] ?? r.kind}</dd>
                <dt>Postcode</dt><dd>{r.postcode ?? <span className="muted">Not given</span>}</dd>
                <dt>Submitted</dt><dd>{fmtDateTime(r.created_at)}</dd>
                <dt>Last activity</dt><dd>{fmtDateTime(r.updated_at)}</dd>
              </dl>
            </div>
          </Panel>

          <Panel title="Decision">
            <div className="stack">
              {r.decision_note ? (
                <div className="stack stack-s">
                  <div className="row row-s"><span className="label">Latest reply to the customer</span><Badge dot={false}>{STATUS[r.status] ?? r.status}</Badge></div>
                  <p className="soft" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{r.decision_note}</p>
                </div>
              ) : <p className="muted small">No decision has been recorded yet.</p>}
              <Notice>A decision is a reply to the customer. It is posted in the conversation and sent as a notification, and it doesn't create a booking, an order or a payment.</Notice>
              <div className="row">
                <ActionButton action="request.decide" body={decide("approved")} className="btn" title="Approve for follow-up" success="Request approved"
                  ask={note("Message to the customer", "Explain what happens next, for example the listing, product or one-off arrangement you will set up.")}>Approve for follow-up</ActionButton>
                <ActionButton action="request.decide" body={decide("info_requested")} className="btn btn-secondary" title="Ask for information" success="Information requested"
                  ask={note("What do you need to know?", "The customer can answer in the conversation below.")}>Ask for information</ActionButton>
                <ActionButton action="request.decide" body={decide("declined")} className="btn btn-danger" title="Decline request" success="Request declined"
                  ask={note("Message to the customer", "Explain why SoConvenient can't help with this.")}>Decline</ActionButton>
              </div>
            </div>
          </Panel>

          <Panel title="Conversation">
            <Thread type="request" id={r.id} thread={d.thread} now={d.now} />
          </Panel>
        </div>

        <aside className="stack">
          <Panel title="Customer">
            {d.requester ? (
              <div className="stack">
                <dl className="dl">
                  <dt>Name</dt><dd>{d.requester.name}</dd>
                  <dt>Email</dt><dd>{d.requester.email}</dd>
                  <dt>Phone</dt><dd>{d.requester.phone ?? <span className="muted">Not provided</span>}</dd>
                </dl>
                {d.canUsers && <div><Link className="btn btn-secondary btn-s" to={`/admin/users/${r.user_id}`}>Open user record</Link></div>}
              </div>
            ) : <p className="muted small">The customer's account could not be found.</p>}
          </Panel>
        </aside>
      </div>
    </div>
  );
}
