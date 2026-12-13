import { useContext } from "react";
import { Link, Links, Meta, Outlet, Scripts, ScrollRestoration, isRouteErrorResponse, useLocation, useRouteError, type LoaderFunctionArgs } from "react-router";
import { isStaff } from "~/.server/core";
import { unreadCount } from "~/.server/comms";
import { areaOf, ctxOf } from "~/.server/load";
import { cartCount } from "~/.server/retail";
import { getSettings, retailReadiness, servicesReadiness } from "~/.server/settings";
import { Icon } from "~/components/icons";
import { NonceContext, SiteFooter, SiteHeader, TabBar, type RootData } from "~/components/shell";
import { Toasts } from "~/components/ui";
import "./app.css";

export async function loader(args: LoaderFunctionArgs): Promise<RootData> {
  const ctx = await ctxOf(args);
  const settings = await getSettings(ctx.db);
  const [cart, unread, retail] = await Promise.all([ctx.user ? cartCount(ctx) : 0, unreadCount(ctx), retailReadiness(ctx, settings, null)]);
  const u = ctx.user;
  return {
    user: u && { id: u.id, name: u.name, email: u.email, staff: isStaff(u), provider: u.provider, driver: u.driver, emailVerified: u.emailVerified },
    cart, unread,
    area: areaOf(args.request),
    servicesOpen: servicesReadiness(ctx.env, settings).ok,
    retailOpen: retail.ok,
    year: new Date(ctx.now).getUTCFullYear(),
  };
}

export const meta = ({ error }: { error?: unknown }) => error ? [
  { title: `${isRouteErrorResponse(error) && error.status === 404 ? "Page not found" : "Something went wrong"} · SoConvenient` },
  { name: "robots", content: "noindex" },
] : [
  { title: "SoConvenient — local services, booked on demand" },
  { name: "description", content: "Book approved local professionals across the UK: trades, cleaning, beauty, automotive, professional services and more. Shopping bought in store and delivered, too." },
];

export const links = () => [
  { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
  { rel: "manifest", href: "/site.webmanifest" },
];

const PRIVATE = /^\/(account|provider|driver|admin|basket|checkout|book|setup|reset|verify|signin|register|forgot)(\/|$)/;

export function Layout({ children }: { children: React.ReactNode }) {
  const nonce = useContext(NonceContext);
  const { pathname } = useLocation();
  return (
    <html lang="en-GB">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" content="#000000" />
        {PRIVATE.test(pathname) && <meta name="robots" content="noindex, nofollow" />}
        <Meta />
        <Links />
      </head>
      <body>
        <a className="skip" href="#main">Skip to content</a>
        {children}
        <ScrollRestoration nonce={nonce} />
        <Scripts nonce={nonce} />
      </body>
    </html>
  );
}

function Chrome({ children }: { children: React.ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main id="main">{children}</main>
      <SiteFooter />
      <TabBar />
      <Toasts />
    </>
  );
}

export default function App() {
  return <Chrome><Outlet /></Chrome>;
}

export function ErrorBoundary() {
  const error = useRouteError();
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const serverMessage = isRouteErrorResponse(error) && error.data && typeof error.data === "object" && "message" in error.data ? String((error.data as { message: unknown }).message) : null;
  const copy = status === 404
    ? { title: "We can't find that page", body: "It may have moved, or the link might be incomplete." }
    : status === 403
      ? { title: "You don't have access to this", body: serverMessage ?? "Your account isn't permitted to view this page." }
      : status >= 500
        ? { title: "Something went wrong on our side", body: "Nothing was changed. Please try again in a moment." }
        : { title: "That didn't work", body: serverMessage ?? "Please go back and try again." };
  if (status >= 500 && !isRouteErrorResponse(error)) console.error(error);
  return (
    <Chrome>
      <div className="wrap wrap-narrow section">
        <div className="empty">
          <div className="empty-icon"><Icon name={status === 404 ? "search" : "alert"} size={26} /></div>
          <span className="eyebrow">Error {status}</span>
          <h1 style={{ fontSize: "1.8rem" }}>{copy.title}</h1>
          <p>{copy.body}</p>
          <div className="row" style={{ justifyContent: "center", marginTop: 8 }}>
            <Link className="btn" to="/">Go to the homepage</Link>
            <Link className="btn btn-secondary" to="/support">Contact support</Link>
          </div>
        </div>
      </div>
    </Chrome>
  );
}
