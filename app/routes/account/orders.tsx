import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { pageParam, q, userCtx } from "~/.server/load";
import { listCustomerOrders } from "~/.server/orders";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { Empty, PageHead, Pager, StatusBadge } from "~/components/ui";
import { ORDER_STATUS, fmtSlot, gbp } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  return q(listCustomerOrders(ctx, { page: pageParam(new URL(args.request.url)) }));
}

export const meta = () => pageTitle("Your orders");

export default function Orders() {
  const { items, page, hasMore } = useLoaderData<typeof loader>();
  return (
    <div className="stack stack-l">
      <PageHead title="Orders" actions={<Link className="btn btn-tangerine" to="/shop">Shop</Link>} />
      {items.length === 0 ? <Empty icon="bag" title="No orders yet" action={<Link className="btn btn-secondary" to="/shop">Browse stores</Link>}>Shopping orders appear here with their live status.</Empty> : (
        <div className="panel"><div className="rows">
          {items.map((o) => (
            <Link key={o.id} className="rowlink" to={`/account/orders/${o.id}`}>
              <div className="grow"><div className="strong">{o.branch}</div><div className="small muted">{o.ref} · {fmtSlot(o.slot_date, o.slot_start_min, o.slot_end_min)} · {o.item_count} {o.item_count === 1 ? "item" : "items"} · {gbp(o.total_pence)}</div></div>
              <StatusBadge status={o.status} labels={ORDER_STATUS} /><Icon name="chevron-right" size={18} className="chev" />
            </Link>
          ))}
        </div></div>
      )}
      <Pager page={page} hasMore={hasMore} />
    </div>
  );
}
