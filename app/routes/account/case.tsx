import { Link, redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { getCase } from "~/.server/comms";
import { q, userCtx } from "~/.server/load";
import { pageTitle } from "~/components/shell";
import { Notice, PageHead, Panel, StatusBadge, Thread, useLiveRefresh } from "~/components/ui";
import { fmtDateTime } from "~/shared/format";
import { CASE_STATUS } from "./support";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  const d = await q(getCase(ctx, args.params.id!));
  if (d.case.user_id !== ctx.user.id) throw redirect(`/admin/support/${d.case.id}`);
  return { case: d.case, thread: d.thread, entityRef: d.entityRef, now: ctx.now };
}

export const meta = () => pageTitle("Support case");

export default function CaseDetail() {
  const { case: c, thread, entityRef, now } = useLoaderData<typeof loader>();
  useLiveRefresh(30_000, c.status !== "resolved");
  return (
    <div className="stack stack-l">
      <PageHead back="/account/support" backLabel="Support" eyebrow={`Case ${c.ref}`} title={c.subject} actions={<StatusBadge status={c.status} labels={CASE_STATUS} />} />
      <p className="muted small">Opened {fmtDateTime(c.created_at)}{c.entity_id && entityRef ? <> · about <Link className="link" to={c.entity_type === "booking" ? `/account/bookings/${c.entity_id}` : `/account/orders/${c.entity_id}`}>{c.entity_type} {entityRef}</Link></> : null}</p>
      {c.status === "resolved" && <Notice tone="ok"><b>Resolved{c.resolved_at ? ` on ${fmtDateTime(c.resolved_at)}` : ""}</b>{c.resolution ? <><br /><span style={{ whiteSpace: "pre-wrap" }}>{c.resolution}</span></> : null}<br /><span className="small">Reply below if you still need help.</span></Notice>}
      <Panel title="Conversation"><Thread type="case" id={c.id} thread={thread} now={now} /></Panel>
    </div>
  );
}
