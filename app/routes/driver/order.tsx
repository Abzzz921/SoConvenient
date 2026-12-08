import { redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { getThread } from "~/.server/comms";
import { q, userCtx } from "~/.server/load";
import { getOrder } from "~/.server/orders";
import { OrderView } from "~/components/order";
import { pageTitle } from "~/components/shell";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  const id = args.params.id!;
  // getOrder decides who may see this order: only the assigned shopper, or an eligible shopper while it is still open, gets through here.
  const data = await q(getOrder(ctx, id));
  if (data.viewer === "customer") throw redirect(`/account/orders/${id}`);
  if (data.viewer === "staff") throw redirect(`/admin/orders/${id}`);
  // A shopper who hasn't accepted the order yet has no access to the conversation.
  return { data, thread: data.viewer === "driver" ? await q(getThread(ctx, "order", id)) : null };
}

export const meta = () => pageTitle("Order");

export default function DriverOrder() {
  const { data, thread } = useLoaderData<typeof loader>();
  return <OrderView data={data} thread={thread} back="/driver" />;
}
