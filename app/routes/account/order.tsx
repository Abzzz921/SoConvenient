import { redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { getThread } from "~/.server/comms";
import { q, userCtx } from "~/.server/load";
import { getOrder } from "~/.server/orders";
import { OrderView } from "~/components/order";
import { pageTitle } from "~/components/shell";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  const id = args.params.id!;
  const data = await q(getOrder(ctx, id));
  if (data.viewer !== "customer") throw redirect(data.viewer === "staff" ? `/admin/orders/${id}` : `/driver/orders/${id}`);
  return { data, thread: await q(getThread(ctx, "order", id)) };
}

export const meta = () => pageTitle("Order");

export default function AccountOrder() {
  const { data, thread } = useLoaderData<typeof loader>();
  return <OrderView data={data} thread={thread} back="/account/orders" />;
}
