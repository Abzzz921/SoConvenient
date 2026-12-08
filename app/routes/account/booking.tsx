import { redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { getBooking } from "~/.server/bookings";
import { getThread } from "~/.server/comms";
import { q, userCtx } from "~/.server/load";
import { BookingView } from "~/components/booking";
import { pageTitle } from "~/components/shell";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  const id = args.params.id!;
  const data = await q(getBooking(ctx, id));
  if (data.viewer !== "customer") throw redirect(data.viewer === "staff" ? `/admin/bookings/${id}` : `/provider/jobs/${id}`);
  return { data, thread: await q(getThread(ctx, "booking", id)) };
}

export const meta = () => pageTitle("Booking");

export default function AccountBooking() {
  const { data, thread } = useLoaderData<typeof loader>();
  return <BookingView data={data} thread={thread} back="/account/bookings" />;
}
