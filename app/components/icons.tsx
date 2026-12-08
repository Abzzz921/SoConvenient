// SoConvenient's own icon set and logo. Every glyph is original: 24px grid, 1.8 stroke, round joins.
import type { SVGProps } from "react";
import { Link } from "react-router";

const PATHS = {
  // Interface
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM20 20l-3.8-3.8",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.5 20c1-3.4 4-5 7.5-5s6.5 1.6 7.5 5",
  users: "M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 19.5c.7-3 3.2-4.5 6.5-4.5s5.8 1.5 6.5 4.5M16 4.6a3.5 3.5 0 0 1 0 6.8M18 15.3c1.9.6 3.1 2 3.5 4.2",
  bell: "M6 16v-5a6 6 0 1 1 12 0v5l1.5 2h-15L6 16ZM10 20.5a2.2 2.2 0 0 0 4 0",
  menu: "M4 7h16M4 12h16M4 17h16",
  x: "M6 6l12 12M18 6 6 18",
  check: "M5 12.5l4.5 4.5L19 7.5",
  "chevron-right": "m9 6 6 6-6 6",
  "chevron-left": "m15 6-6 6 6 6",
  "chevron-down": "m6 9 6 6 6-6",
  "arrow-right": "M5 12h14M13 6l6 6-6 6",
  "arrow-left": "M19 12H5M11 6l-6 6 6 6",
  "arrow-up": "M12 19V5M6 11l6-6 6 6",
  "arrow-down": "M12 5v14M6 13l6 6 6-6",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  pin: "M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.8 12 21 12 21ZM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3.2 2",
  calendar: "M5 6h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1ZM4 10.5h16M8 3.5v4M16 3.5v4",
  star: "M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.7l5.9-.8L12 3.5Z",
  card: "M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1ZM3 10h18M7 14.5h3",
  wallet: "M4 7.5A1.5 1.5 0 0 1 5.5 6H17v3M4 7.5V17a1.5 1.5 0 0 0 1.5 1.5H19a1 1 0 0 0 1-1V10a1 1 0 0 0-1-1H5.5A1.5 1.5 0 0 1 4 7.5ZM16 13.7v.2",
  message: "M5 5h14a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 17h-7l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 5 5Z",
  upload: "M12 16V4M7 8.5 12 4l5 4.5M4.5 15.5v3A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5v-3",
  download: "M12 4v12M7 11.5l5 4.5 5-4.5M4.5 15.5v3A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5v-3",
  camera: "M4.5 8h3L9 5.5h6L16.5 8h3A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-8A1.5 1.5 0 0 1 4.5 8ZM12 16a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  file: "M7 3.5h6.5L18 8v11.5a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1ZM13 3.5v5h5M9 13h6M9 16.5h4",
  trash: "M5 7h14M9.5 7V4.5h5V7M7 7l.8 12a1 1 0 0 0 1 1h6.4a1 1 0 0 0 1-1L17 7M10 11v5M14 11v5",
  pen: "M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 3L8 18.5 4 20ZM14.5 6l3 3",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM9 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  logout: "M10 4.5H6A1.5 1.5 0 0 0 4.5 6v12A1.5 1.5 0 0 0 6 19.5h4M15 8l4.5 4-4.5 4M19 12H9.5",
  alert: "M12 4 2.8 19.5h18.4L12 4ZM12 10v4.5M12 17.2v.3",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v5.5M12 7.6v.3",
  help: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.8M12 16.6v.3",
  list: "M9 7h11M9 12h11M9 17h11M4.5 7H5M4.5 12H5M4.5 17H5",
  grid: "M4.5 4.5h6v6h-6zM13.5 4.5h6v6h-6zM4.5 13.5h6v6h-6zM13.5 13.5h6v6h-6z",
  chart: "M4 20V4M4 20h16M8 16v-4M12.5 16V8M17 16v-6",
  tag: "M3.5 12.5V5A1.5 1.5 0 0 1 5 3.5h7.5L21 12l-9 9-8.500-8.500ZM8 8v.2",
  store: "M4 9.500 5.500 4h13L20 9.500M4 9.500a2.700 2.700 0 0 0 5.300 0 2.700 2.700 0 0 0 5.400 0 2.700 2.700 0 0 0 5.300 0M5.500 12.500V20h13v-7.500M10 20v-4.500h4V20",
  phone: "M8 3.5h8A1.5 1.5 0 0 1 17.5 5v14a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 19V5A1.5 1.5 0 0 1 8 3.5ZM11 17.5h2",
  mail: "M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1ZM3.5 7.500 12 13l8.500-5.500",
  lock: "M6.5 11h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1ZM8.500 11V8a3.500 3.500 0 0 1 7 0v3",
  key: "M14.5 14a5 5 0 1 0-4.600-3L3.500 17.400v3.100h3.200v-2.300H9v-2.300h2l1.200-1.200c.700.200 1.500.300 2.300.300ZM16 8v.2",
  eye: "M2.5 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12ZM12 14.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z",
  external: "M13 5h6v6M19 5l-8 8M10 6H6a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-4",
  refresh: "M19.5 12a7.500 7.500 0 0 1-13 5.100M4.500 12a7.500 7.500 0 0 1 13-5.100M17.500 3.500v3.600h-3.600M6.500 20.500v-3.600h3.600",
  navigation: "M20 4 4.500 10.500l6.500 2.500 2.500 6.500L20 4Z",
  filter: "M4 6h16M7 12h10M10 18h4",
  receipt: "M6 3.500h12v17l-2.400-1.600-2.400 1.600L12 19l-1.200 1.500-2.400-1.600L6 20.500v-17ZM9 8h6M9 12h6",
  flag: "M5 21V4M5 5h11l-1.800 3.500L16 12H5",
  power: "M12 3.500v8M7 6.500a7.500 7.500 0 1 0 10 0",
  route: "M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM8 17h6.500a3 3 0 0 0 0-6h-5a3 3 0 0 1 0-6H16",
  swap: "M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4",
  // Categories
  wrench: "M15.5 4.500a4.500 4.500 0 0 0-4.300 5.900l-6.700 6.700a1.700 1.700 0 0 0 2.400 2.400l6.700-6.700a4.500 4.500 0 0 0 5.700-5.700L16.500 10 14 7.500l2.800-2.800a4.500 4.500 0 0 0-1.300-.2Z",
  home: "M4 11l8-7 8 7M6 9.500V20h12V9.500M10 20v-5.500h4V20",
  sparkle: "M12 3.500l1.800 5 5 1.800-5 1.800-1.800 5-1.800-5-5-1.800 5-1.800 1.800-5ZM18.500 15.500l.8 2.200 2.200.8-2.200.8-.8 2.200-.8-2.200-2.200-.8 2.200-.8.8-2.200Z",
  bag: "M5.500 8h13l1 12h-15l1-12ZM9 8V7a3 3 0 0 1 6 0v1",
  box: "M12 3.500 20 8v8l-8 4.500L4 16V8l8-4.500ZM4 8l8 4.500L20 8M12 12.500v8",
  van: "M3 7h10.500v9.500H3zM13.500 10h4l3 3v3.500h-7M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
  car: "M5 11l1.700-4.500a1.500 1.500 0 0 1 1.400-1h7.800a1.500 1.500 0 0 1 1.400 1L19 11M4 11h16a1 1 0 0 1 1 1v5H3v-5a1 1 0 0 1 1-1ZM6 17v2M18 17v2M7 14h.2M16.800 14h.2",
  scissors: "M6.500 9.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5ZM6.500 19.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5ZM8.600 8.400 20 18M8.600 15.600 20 6",
  leaf: "M6 18.500C5 10.500 10.500 5 19.500 4.500 20 13.500 14.500 19 6 18.500ZM4.500 20c2-5 5.500-8.500 10-10.500",
  paw: "M12 20c-3 0-5-1.500-5-3.500S9.500 12 12 12s5 2.500 5 4.500S15 20 12 20ZM6 11a1.600 1.600 0 1 0 0-3.200A1.600 1.600 0 0 0 6 11ZM18 11a1.600 1.600 0 1 0 0-3.200 1.600 1.600 0 0 0 0 3.200ZM9.500 7.200a1.600 1.600 0 1 0 0-3.200 1.600 1.600 0 0 0 0 3.200ZM14.500 7.200a1.600 1.600 0 1 0 0-3.200 1.600 1.600 0 0 0 0 3.200Z",
  laptop: "M5.500 5.500h13a1 1 0 0 1 1 1V15h-15V6.500a1 1 0 0 1 1-1ZM2.500 18.500h19M4.500 15l-2 3.500M19.500 15l2 3.500",
  briefcase: "M4 8h16a1 1 0 0 1 1 1v9.500a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1ZM9 8V5.500h6V8M3 13h18",
  book: "M12 6.500C10 5 7.500 4.500 4 4.500v13c3.500 0 6 .5 8 2 2-1.500 4.500-2 8-2v-13c-3.500 0-6 .5-8 2ZM12 6.500v13",
  spark: "M12 3v4M12 17v4M3 12h4M17 12h4M5.600 5.600l2.800 2.800M15.600 15.600l2.800 2.800M18.400 5.600l-2.800 2.800M8.400 15.600l-2.800 2.800",
  heart: "M12 20S4 15 4 9.500A4.300 4.300 0 0 1 12 7.300 4.300 4.300 0 0 1 20 9.500C20 15 12 20 12 20Z",
  building: "M5 20.500v-16h9v16M14 9.500h5v11M3 20.500h18M8 8h3M8 11.500h3M8 15h3",
  hand: "M8 13V6.500a1.500 1.500 0 0 1 3 0V11M11 11V5a1.500 1.500 0 0 1 3 0v6M14 11V6.500a1.500 1.500 0 0 1 3 0V14c0 4-2.500 6.500-6 6.500-2.500 0-4-1-5.500-3.500l-2-3.500A1.500 1.500 0 0 1 6 12l2 2.500",
  cup: "M5 8h12v6a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5V8ZM17 9.500h1.500a2.500 2.500 0 0 1 0 5H17M8 3.500v2M12 3.500v2",
  bolt: "M13 3 5 13.500h6L10 21l8-10.500h-6L13 3Z",
  recycle: "M7 19 3.500 13l3.500-6M7 13H3.500M17 5l3.500 6-3.500 6M17 11h3.500M9.500 4.500h5M9.500 19.500h5",
  shield: "M12 3.500 19 6v5.500c0 4.500-3 7.500-7 9-4-1.500-7-4.500-7-9V6l7-2.500ZM9 12l2.200 2.200 4-4.200",
  basket: "M3.500 10h17L19 19.500H5L3.500 10ZM8 10l3-6M16 10l-3-6M9 13.500v3M12 13.500v3M15 13.500v3",
  shirt: "M9 4 4 6.500l1.500 4L8 9.500V20h8V9.500l2.500 1 1.500-4L15 4a3 3 0 0 1-6 0Z",
  droplet: "M12 3.500s6 6.200 6 10.500a6 6 0 0 1-12 0c0-4.300 6-10.500 6-10.500Z",
  sofa: "M5 11V8a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3M3 13a2 2 0 0 1 4 0v2h10v-2a2 2 0 0 1 4 0v5H3v-5ZM5.500 18v2M18.500 18v2",
} as const;

export type IconName = keyof typeof PATHS;
export const hasIcon = (name: string | null | undefined): name is IconName => !!name && name in PATHS;

export function Icon({ name, size = 20, ...rest }: { name: IconName; size?: number } & Omit<SVGProps<SVGSVGElement>, "name">) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest}>
      <path d={PATHS[name]} />
    </svg>
  );
}

/** Icon for an admin-configured category name, falling back to a neutral tag when the name is unknown. */
export function CategoryIcon({ name, size = 22 }: { name: string | null | undefined; size?: number }) {
  return <Icon name={hasIcon(name) ? name : "tag"} size={size} />;
}

/** The mark: a single route that bends twice (an "S") and arrives at a dot. */
export function LogoMark({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="10" fill="#15140f" />
      <path d="M19.6 10.2c-1.1-1.300-2.600-2-4.500-2-2.800 0-4.700 1.500-4.700 3.700 0 4.900 10.300 2.500 10.300 8 0 2.400-2.100 3.900-5.100 3.900-2.200 0-4-.8-5.400-2.300" fill="none" stroke="#faf8f3" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="22.300" cy="8.600" r="2.500" fill="#ff6a2b" />
    </svg>
  );
}

export function Logo({ href = "/" }: { href?: string }) {
  return (
    <Link className="logo" to={href} aria-label="SoConvenient home">
      <LogoMark />
      <span className="so">soconvenient</span>
    </Link>
  );
}

export function Stars({ value, size = 16 }: { value: number; size?: number }) {
  const rounded = Math.round(value);
  return (
    <span className="stars" role="img" aria-label={`${value.toFixed(1)} out of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <svg key={n} width={size} height={size} viewBox="0 0 24 24" className={n <= rounded ? undefined : "off"} fill="currentColor" aria-hidden="true">
          <path d={PATHS.star} />
        </svg>
      ))}
    </span>
  );
}
