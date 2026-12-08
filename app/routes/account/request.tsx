import { redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { getRequest } from "~/.server/comms";
import { q, userCtx } from "~/.server/load";
import { pageTitle } from "~/components/shell";
import { FileLinks, Notice, PageHead, Panel, StatusBadge, Thread, useLiveRefresh } from "~/components/ui";
import { fmtDateTime, label } from "~/shared/format";
import { REQUEST_STATUS } from "./requests";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  const d = await q(getRequest(ctx, args.params.id!));
  if (d.request.user_id !== ctx.user.id) throw redirect(`/admin/requests/${d.request.id}`);
  return { ...d, now: ctx.now };
}

export const meta = () => pageTitle("Request");

export default function RequestDetail() {
  const { request: r, thread, attachments, now } = useLoaderData<typeof loader>();
  useLiveRefresh(30_000);
  return (
    <div className="stack stack-l theme-request">
      <PageHead back="/account/requests" backLabel="Your requests" eyebrow={`Request ${r.ref}`} title={r.title} actions={<StatusBadge status={r.status} labels={REQUEST_STATUS} />} />
      {r.status === "new" && <Notice tone="info" icon="clock">Our team has your request and will reply here. Nothing is booked or charged from a request.</Notice>}
      {r.decision_note && <Notice tone={r.status === "declined" ? "warn" : r.status === "approved" ? "ok" : "info"}><b>{REQUEST_STATUS[r.status]}</b><br /><span style={{ whiteSpace: "pre-wrap" }}>{r.decision_note}</span></Notice>}
      <Panel title="What you asked for">
        <dl className="dl">
          <dt>Type</dt><dd>{label(r.kind)}</dd>
          <dt>Sent</dt><dd>{fmtDateTime(r.created_at)}</dd>
          {r.postcode && <><dt>Postcode</dt><dd>{r.postcode}</dd></>}
          <dt>Details</dt><dd style={{ whiteSpace: "pre-wrap" }}>{r.description}</dd>
        </dl>
        {attachments.length > 0 && <div style={{ marginTop: 16 }}><FileLinks keys={attachments} /></div>}
      </Panel>
      <Panel title="Conversation"><Thread type="request" id={r.id} thread={thread} now={now} /></Panel>
    </div>
  );
}
