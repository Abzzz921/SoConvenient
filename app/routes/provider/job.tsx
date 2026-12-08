import { redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { getBooking } from "~/.server/bookings";
import { getThread } from "~/.server/comms";
import { q, userCtx } from "~/.server/load";
import { BookingView } from "~/components/booking";
import { pageTitle } from "~/components/shell";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  const id = args.params.id!;
  // getBooking decides who may see this booking: only the assigned provider or one holding a live offer gets through here.
  const data = await q(getBooking(ctx, id));
  if (data.viewer === "customer") throw redirect(`/account/bookings/${id}`);
  if (data.viewer === "staff") throw redirect(`/admin/bookings/${id}`);
  // An offered provider has no access to the conversation until they accept.
  return { data, thread: data.viewer === "provider" ? await q(getThread(ctx, "booking", id)) : null };
}

export const meta = () => pageTitle("Job");

export default function ProviderJob() {
  const { data, thread } = useLoaderData<typeof loader>();
  return <BookingView data={data} thread={thread} back="/provider/jobs" />;
}
