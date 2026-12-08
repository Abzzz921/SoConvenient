import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listMyCases } from "~/.server/comms";
import { q, userCtx } from "~/.server/load";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { Empty, PageHead, StatusBadge } from "~/components/ui";
import { fmtShort } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  return { items: await q(listMyCases(await userCtx(args))) };
}

export const meta = () => pageTitle("Support");
export const CASE_STATUS: Record<string, string> = { open: "Open", pending: "Waiting for your reply", resolved: "Resolved" };

export default function SupportCases() {
  const { items } = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l">
      <PageHead title="Support" sub="Your conversations with the SoConvenient team." actions={<Link className="btn" to="/support">Contact support</Link>} />
      {items.length === 0 ? <Empty icon="message" title="No support conversations" action={<Link className="btn btn-secondary" to="/support">Contact support</Link>}>If you need help with a booking, an order or your account, start a conversation.</Empty> : (
        <div className="panel"><div className="rows">
          {items.map((c) => (
            <Link key={c.id} className="rowlink" to={`/account/support/${c.id}`}>
              <div className="grow"><div className="strong">{c.subject}</div><div className="small muted">{c.ref}{c.kind === "dispute" ? " · Reported problem" : ""} · updated {fmtShort(c.updated_at)}</div></div>
              <StatusBadge status={c.status} labels={CASE_STATUS} /><Icon name="chevron-right" size={18} className="chev" />
            </Link>
          ))}
        </div></div>
      )}
    </div>
  );
}
