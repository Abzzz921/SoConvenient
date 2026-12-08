import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listMyRequests } from "~/.server/comms";
import { q, userCtx } from "~/.server/load";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { Empty, PageHead, StatusBadge } from "~/components/ui";
import { fmtShort, label } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  return { items: await q(listMyRequests(await userCtx(args))) };
}

export const meta = () => pageTitle("Your requests");
export const REQUEST_STATUS: Record<string, string> = { new: "Received", info_requested: "We need more detail", approved: "We can help", declined: "We can't help" };

export default function Requests() {
  const { items } = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l theme-request">
      <PageHead title="Requests" sub="Things you've asked us for that aren't in the catalogue." actions={<Link className="btn btn-butter" to="/request">New request</Link>} />
      {items.length === 0 ? <Empty icon="sparkle" title="No requests yet" action={<Link className="btn btn-secondary" to="/request">Request anything</Link>}>Can't find a service or product? Tell us what you need and our team will reply.</Empty> : (
        <div className="panel"><div className="rows">
          {items.map((r) => (
            <Link key={r.id} className="rowlink" to={`/account/requests/${r.id}`}>
              <div className="grow"><div className="strong">{r.title}</div><div className="small muted">{r.ref} · {label(r.kind)} · updated {fmtShort(r.updated_at)}</div></div>
              <StatusBadge status={r.status} labels={REQUEST_STATUS} /><Icon name="chevron-right" size={18} className="chev" />
            </Link>
          ))}
        </div></div>
      )}
    </div>
  );
}
