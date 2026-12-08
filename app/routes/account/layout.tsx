import { Outlet, type LoaderFunctionArgs } from "react-router";
import { userCtx } from "~/.server/load";
import { PortalShell, useRoot } from "~/components/shell";

export async function loader(args: LoaderFunctionArgs) {
  await userCtx(args);
  return null;
}

export default function AccountLayout() {
  const { unread } = useRoot();
  return (
    <PortalShell title="Your account" items={[
      { to: "/account", label: "Overview", icon: "home", end: true },
      { to: "/account/bookings", label: "Bookings", icon: "calendar" },
      { to: "/account/orders", label: "Orders", icon: "bag" },
      { to: "/account/requests", label: "Requests", icon: "sparkle" },
      { to: "/account/support", label: "Support", icon: "message" },
      { to: "/account/notifications", label: "Notifications", icon: "bell", count: unread },
      { to: "/account/addresses", label: "Addresses", icon: "pin" },
      { to: "/account/profile", label: "Profile and security", icon: "lock" },
    ]}>
      <Outlet />
    </PortalShell>
  );
}
