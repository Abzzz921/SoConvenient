// Site chrome shared by every page: header, mobile tab bar, footer and the portal layout.
import { createContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Form, Link, NavLink, useLocation, useRouteLoaderData } from "react-router";
import { Icon, Logo, type IconName } from "./icons";
import { api, toast } from "./ui";

/** CSP nonce for inline scripts, provided by entry.server in production. */
export const NonceContext = createContext<string | undefined>(undefined);

export interface RootData {
  user: { id: string; name: string; email: string; staff: boolean; provider: string | null; driver: string | null; emailVerified: boolean } | null;
  cart: number;
  unread: number;
  servicesOpen: boolean;
  retailOpen: boolean;
  year: number;
}
const SIGNED_OUT: RootData = { user: null, cart: 0, unread: 0, servicesOpen: false, retailOpen: false, year: 0 };
/** Session summary loaded once by the root route. */
export const useRoot = (): RootData => (useRouteLoaderData("root") as RootData | undefined) ?? SIGNED_OUT;

export const pageTitle = (title: string, description?: string) => [
  { title: `${title} · SoConvenient` },
  ...(description ? [{ name: "description", content: description }] : []),
];

async function signOut() {
  const res = await api("auth.logout");
  if (res.ok) window.location.assign("/");
  else toast(res.error.message, true);
}

function AccountMenu({ user }: { user: NonNullable<RootData["user"]> }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const { pathname } = useLocation();
  useEffect(() => {
    if (ref.current) ref.current.open = false;
  }, [pathname]);
  useEffect(() => {
    const close = (e: Event) => {
      if (ref.current?.open && !ref.current.contains(e.target as Node)) ref.current.open = false;
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && ref.current) ref.current.open = false;
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", esc);
    };
  }, []);
  return (
    <details className="menu" ref={ref}>
      <summary className="tool" aria-label="Account menu"><span className="avatar" style={{ width: 34, height: 34, fontSize: "0.9rem" }}>{user.name.trim().charAt(0).toUpperCase() || "?"}</span></summary>
      <div className="menu-pop">
        <div className="who">Signed in as<br /><b style={{ color: "var(--ink)" }}>{user.name}</b></div>
        <Link to="/account"><Icon name="user" size={18} />Your account</Link>
        <Link to="/account/bookings"><Icon name="calendar" size={18} />Bookings</Link>
        <Link to="/account/orders"><Icon name="bag" size={18} />Orders</Link>
        <hr />
        <Link to="/provider"><Icon name="briefcase" size={18} />{user.provider ? "Provider portal" : "Offer your services"}</Link>
        <Link to="/driver"><Icon name="van" size={18} />{user.driver ? "Shopper & driver portal" : "Shop & deliver"}</Link>
        {user.staff && <Link to="/admin"><Icon name="settings" size={18} />Administration</Link>}
        <hr />
        <button type="button" onClick={signOut}><Icon name="logout" size={18} />Sign out</button>
      </div>
    </details>
  );
}

export function SiteHeader() {
  const { user, cart, unread } = useRoot();
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return (
    <header className={scrolled ? "site-header scrolled" : "site-header"}>
      <div className="wrap bar">
        <Logo />
        <nav className="main-nav" aria-label="Main">
          <NavLink to="/services">Services</NavLink>
          <NavLink to="/shop">Shop</NavLink>
          <NavLink to="/request">Request anything</NavLink>
        </nav>
        <Form className="header-search" action="/search" method="get" role="search">
          <div className="searchbox">
            <Icon name="search" size={18} />
            <input type="search" name="q" placeholder="Search services and products" aria-label="Search services and products" maxLength={80} />
          </div>
        </Form>
        <div className="header-tools">
          <Link className="tool only-mobile" to="/search" aria-label="Search"><Icon name="search" /></Link>
          {user && (
            <Link className="tool" to="/account/notifications" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}>
              <Icon name="bell" />{unread > 0 && <span className="count">{unread > 99 ? "99+" : unread}</span>}
            </Link>
          )}
          <Link className="tool only-desktop" to="/basket" aria-label={cart ? `Basket, ${cart} items` : "Basket"}>
            <Icon name="basket" />{cart > 0 && <span className="count">{cart}</span>}
          </Link>
          {user ? <AccountMenu user={user} /> : <Link className="btn btn-s" to="/signin">Sign in</Link>}
        </div>
      </div>
    </header>
  );
}

export function TabBar() {
  const { user, cart } = useRoot();
  const tabs: { to: string; label: string; icon: IconName; end?: boolean; count?: number }[] = [
    { to: "/", label: "Home", icon: "home", end: true },
    { to: "/services", label: "Services", icon: "wrench" },
    { to: "/shop", label: "Shop", icon: "bag" },
    { to: "/basket", label: "Basket", icon: "basket", count: cart },
    { to: user ? "/account" : "/signin", label: user ? "Account" : "Sign in", icon: "user" },
  ];
  return (
    <nav className="tabbar" aria-label="Primary">
      {tabs.map((t) => (
        <NavLink key={t.to} to={t.to} end={t.end}>
          <Icon name={t.icon} size={22} />{t.count ? <span className="count">{t.count}</span> : null}
          <span>{t.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}

export function SiteFooter() {
  const { user, year } = useRoot();
  return (
    <footer className="site-footer">
      <div className="wrap">
        <div className="cols">
          <div className="stack">
            <Logo />
            <p className="small" style={{ maxWidth: "30ch" }}>Book a trusted local service or have your shopping bought and brought to you.</p>
          </div>
          <div>
            <h4>Explore</h4>
            <ul>
              <li><Link to="/services">Services</Link></li>
              <li><Link to="/shop">Shop and delivery</Link></li>
              <li><Link to="/request">Request anything</Link></li>
              <li><Link to="/search">Search</Link></li>
            </ul>
          </div>
          <div>
            <h4>Work with us</h4>
            <ul>
              <li><Link to="/become-a-provider">Become a provider</Link></li>
              <li><Link to="/drive">Shop and deliver</Link></li>
            </ul>
          </div>
          <div>
            <h4>Help</h4>
            <ul>
              <li><Link to="/about">How pricing works</Link></li>
              <li><Link to="/support">Support</Link></li>
              <li><Link to="/policies">Policies</Link></li>
              <li><Link to={user ? "/account" : "/signin"}>{user ? "Your account" : "Sign in"}</Link></li>
            </ul>
          </div>
        </div>
        <div className="legal">
          <span>© {year || ""} SoConvenient</span>
          <span>Services across the UK · Shopping and delivery around Dagenham</span>
        </div>
      </div>
    </footer>
  );
}

export interface PortalItem { to: string; label: string; icon: IconName; count?: number; end?: boolean }
export function PortalShell({ title, items, children }: { title: string; items: PortalItem[]; children: ReactNode }) {
  return (
    <div className="wrap portal">
      <nav className="portal-nav" aria-label={title}>
        <span className="nav-title eyebrow">{title}</span>
        {items.map((i) => (
          <NavLink key={i.to} to={i.to} end={i.end}>
            <Icon name={i.icon} size={18} />{i.label}{i.count ? <span className="count">{i.count}</span> : null}
          </NavLink>
        ))}
      </nav>
      <div className="portal-main">{children}</div>
    </div>
  );
}
