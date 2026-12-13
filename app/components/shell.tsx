// Site chrome shared by every page: header, mobile tab bar, footer and the portal layout.
import { createContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Form, Link, NavLink, useLocation, useRevalidator, useRouteLoaderData } from "react-router";
import { normalisePostcode } from "~/shared/format";
import { Icon, Logo, type IconName } from "./icons";
import { api, toast } from "./ui";

/** CSP nonce for inline scripts, provided by entry.server in production. */
export const NonceContext = createContext<string | undefined>(undefined);

export interface RootData {
  user: { id: string; name: string; email: string; staff: boolean; provider: string | null; driver: string | null; emailVerified: boolean } | null;
  cart: number;
  unread: number;
  /** The visitor's chosen postcode, if they've given one. */
  area: string | null;
  servicesOpen: boolean;
  retailOpen: boolean;
  year: number;
}
const SIGNED_OUT: RootData = { user: null, cart: 0, unread: 0, area: null, servicesOpen: false, retailOpen: false, year: 0 };
/** Session summary loaded once by the root route. */
export const useRoot = (): RootData => (useRouteLoaderData("root") as RootData | undefined) ?? SIGNED_OUT;

export const pageTitle = (title: string, description?: string) => [
  { title: `${title} · SoConvenient` },
  ...(description ? [{ name: "description", content: description }] : []),
];

/** Remember the visitor's postcode for a year (or forget it with null). Returns false for an invalid postcode. */
export function rememberArea(input: string | null): boolean {
  if (input === null) { document.cookie = "sc_area=; Path=/; Max-Age=0; SameSite=Lax"; return true; }
  const pc = normalisePostcode(input);
  if (!pc) return false;
  document.cookie = `sc_area=${encodeURIComponent(pc.postcode)}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  return true;
}

/** Header control showing the visitor's area; one postcode serves search, service availability, booking and delivery. */
function AreaPicker({ area }: { area: string | null }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const { revalidate } = useRevalidator();
  const [error, setError] = useState<string | null>(null);
  function save(value: string | null) {
    if (!rememberArea(value)) return setError("Enter a full UK postcode, like RM9 6BF.");
    setError(null);
    if (ref.current) ref.current.open = false;
    void revalidate();
  }
  return (
    <details className="menu area" ref={ref}>
      <summary className="area-btn" aria-label={area ? `Your area: ${area}. Change` : "Set your postcode"}><Icon name="pin" size={16} /><span>{area ? area.split(" ")[0] : "Your area"}</span></summary>
      <div className="menu-pop area-pop">
        <form className="stack stack-s" onSubmit={(e) => { e.preventDefault(); save(String(new FormData(e.currentTarget).get("pc") ?? "")); }}>
          <label className="strong" htmlFor="area-pc">Your postcode</label>
          <span className="small muted">Used to show who covers you and where we deliver.</span>
          <div className="row row-s"><input id="area-pc" name="pc" className="input" defaultValue={area ?? ""} placeholder="e.g. RM9 6BF" maxLength={10} autoComplete="postal-code" required /><button className="btn">Save</button></div>
          {error && <span className="form-error" role="alert">{error}</span>}
          {area && <button type="button" className="link small" style={{ alignSelf: "flex-start" }} onClick={() => save(null)}>Forget my postcode</button>}
        </form>
      </div>
    </details>
  );
}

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
      <summary className="tool" aria-label="Account menu"><span className="avatar" style={{ width: 30, height: 30, fontSize: "0.82rem" }}>{user.name.trim().charAt(0).toUpperCase() || "?"}</span></summary>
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
  const { user, cart, unread, area } = useRoot();
  const portal = /^\/(admin|provider|driver)(\/|$)/.test(useLocation().pathname);
  return (
    <header className="site-header on-dark">
      <div className="wrap bar">
        <Logo />
        <nav className="main-nav" aria-label="Main">
          <NavLink to="/services">Services</NavLink>
          <NavLink to="/shop">Shopping</NavLink>
          <NavLink to="/request">Request anything</NavLink>
        </nav>
        <Form className="header-search" action="/search" method="get" role="search">
          <div className="searchbox">
            <Icon name="search" size={18} />
            <input type="search" name="q" placeholder="Search services and products" aria-label="Search services and products" maxLength={80} />
          </div>
        </Form>
        <div className="header-tools">
          {!portal && <AreaPicker area={area} />}
          {user && (
            <Link className="tool" to="/account/notifications" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}>
              <Icon name="bell" />{unread > 0 && <span className="count">{unread > 99 ? "99+" : unread}</span>}
            </Link>
          )}
          <Link className="tool" to="/basket" aria-label={cart ? `Basket, ${cart} items` : "Basket"}>
            <Icon name="basket" />{cart > 0 && <span className="count">{cart}</span>}
          </Link>
          {user ? <AccountMenu user={user} /> : <Link className="btn btn-light btn-s" to="/signin">Sign in</Link>}
        </div>
      </div>
    </header>
  );
}

export function TabBar() {
  const { user } = useRoot();
  const tabs: { to: string; label: string; icon: IconName; end?: boolean; count?: number }[] = [
    { to: "/", label: "Home", icon: "home", end: true },
    { to: "/services", label: "Services", icon: "wrench" },
    { to: "/search", label: "Search", icon: "search" },
    { to: "/shop", label: "Shop", icon: "bag" },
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
          <div><Logo /></div>
          <div>
            <h4>Explore</h4>
            <ul>
              <li><Link to="/services">Services</Link></li>
              <li><Link to="/book">Book a service</Link></li>
              <li><Link to="/shop">Shopping and delivery</Link></li>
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
              <li><Link to="/about">How SoConvenient works</Link></li>
              <li><Link to="/support">Support</Link></li>
              <li><Link to="/policies">Policies</Link></li>
              <li><Link to={user ? "/account" : "/signin"}>{user ? "Your account" : "Sign in"}</Link></li>
            </ul>
          </div>
        </div>
        <div className="legal">
          <span>© {year || ""} SoConvenient</span>
          <span>Prices in GBP</span>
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
