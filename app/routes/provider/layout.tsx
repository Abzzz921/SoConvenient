import { Outlet, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { userCtx } from "~/.server/load";
import { PortalShell, useRoot, type PortalItem } from "~/components/shell";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  // Navigation only: every child route checks the provider's status again in its own loader.
  return { status: ctx.user.provider };
}

const WORKSPACE: PortalItem[] = [
  { to: "/provider", label: "Overview", icon: "home", end: true },
  { to: "/provider/jobs", label: "Jobs", icon: "calendar" },
  { to: "/provider/listings", label: "Listings", icon: "list" },
  { to: "/provider/availability", label: "Availability", icon: "clock" },
  { to: "/provider/earnings", label: "Earnings", icon: "wallet" },
  { to: "/provider/reviews", label: "Reviews", icon: "star" },
  { to: "/provider/profile", label: "Profile & documents", icon: "user" },
];

export default function ProviderLayout() {
  const { status } = useLoaderData<typeof loader>();
  const { unread } = useRoot();
  const items: PortalItem[] = status === "approved"
    ? WORKSPACE
    : status
      ? [{ to: "/provider", label: "Application", icon: "shield", end: true }, { to: "/provider/profile", label: "Profile & documents", icon: "user" }]
      : [{ to: "/provider", label: "Apply", icon: "briefcase", end: true }];
  return (
    <PortalShell title="Provider portal" items={[
      ...items,
      { to: "/account/notifications", label: "Notifications", icon: "bell", count: unread },
      { to: "/account/support", label: "Support", icon: "message" },
    ]}>
      <Outlet />
    </PortalShell>
  );
}
