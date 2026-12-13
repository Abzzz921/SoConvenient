import { Outlet, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { can, type Capability } from "~/.server/core";
import { staffCtx } from "~/.server/load";
import type { IconName } from "~/components/icons";
import { PortalShell } from "~/components/shell";

const NAV: { to: string; label: string; icon: IconName; cap: Capability; end?: boolean }[] = [
  { to: "/admin", label: "Overview", icon: "chart", cap: "staff", end: true },
  { to: "/admin/bookings", label: "Bookings", icon: "calendar", cap: "bookings.view" },
  { to: "/admin/providers", label: "Find providers", icon: "search", cap: "bookings.view" },
  { to: "/admin/orders", label: "Orders", icon: "bag", cap: "orders.view" },
  { to: "/admin/support", label: "Support", icon: "message", cap: "support" },
  { to: "/admin/requests", label: "Requests", icon: "sparkle", cap: "requests" },
  { to: "/admin/applications", label: "Applications", icon: "shield", cap: "applications" },
  { to: "/admin/users", label: "Users", icon: "users", cap: "users.view" },
  { to: "/admin/listings", label: "Listings", icon: "list", cap: "catalogue" },
  { to: "/admin/reviews", label: "Reviews", icon: "star", cap: "reviews" },
  { to: "/admin/categories", label: "Categories", icon: "grid", cap: "taxonomy" },
  { to: "/admin/catalogue", label: "Stores & catalogue", icon: "store", cap: "catalogue" },
  { to: "/admin/finance", label: "Finance", icon: "wallet", cap: "finance" },
  { to: "/admin/settings", label: "Settings & launch", icon: "settings", cap: "settings" },
  { to: "/admin/audit", label: "Audit log", icon: "file", cap: "audit" },
];

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args);
  // Only sections this staff member may open are listed; every page re-checks its own capability on the server.
  return { allowed: NAV.filter((n) => can(ctx.user, n.cap)).map((n) => n.to) };
}

export default function AdminLayout() {
  const { allowed } = useLoaderData<typeof loader>();
  return (
    <PortalShell title="Administration" items={NAV.filter((n) => allowed.includes(n.to)).map(({ cap: _cap, ...item }) => item)}>
      <Outlet />
    </PortalShell>
  );
}
