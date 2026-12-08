import { Outlet, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { userCtx } from "~/.server/load";
import { PortalShell, useRoot, type PortalItem } from "~/components/shell";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  // Navigation only: every child route checks the driver's status again in its own loader.
  return { status: ctx.user.driver };
}

export default function DriverLayout() {
  const { status } = useLoaderData<typeof loader>();
  const { unread } = useRoot();
  const items: PortalItem[] = status === "approved"
    ? [
        { to: "/driver", label: "Dashboard", icon: "van", end: true },
        { to: "/driver/history", label: "History & earnings", icon: "receipt" },
        { to: "/driver/profile", label: "Profile & documents", icon: "user" },
      ]
    : status
      ? [{ to: "/driver", label: "Application", icon: "shield", end: true }, { to: "/driver/profile", label: "Profile & documents", icon: "user" }]
      : [{ to: "/driver", label: "Apply", icon: "van", end: true }];
  return (
    <PortalShell title="Shopper & driver" items={[
      ...items,
      { to: "/account/notifications", label: "Notifications", icon: "bell", count: unread },
      { to: "/account/support", label: "Support", icon: "message" },
    ]}>
      <Outlet />
    </PortalShell>
  );
}
