// Display helpers shared by server and client. UK English, GBP, Europe/London.
export const TZ = "Europe/London";

export function gbp(pence: number | null | undefined): string {
  if (pence == null) return "—";
  const sign = pence < 0 ? "−" : "";
  const abs = Math.abs(pence);
  const pounds = Math.floor(abs / 100).toLocaleString("en-GB");
  return `${sign}£${pounds}.${String(abs % 100).padStart(2, "0")}`;
}

/** Parse a pounds string such as "12", "12.5" or "£1,234.56" into pence. Returns null if invalid. */
export function parseGbp(input: unknown): number | null {
  if (typeof input === "number") input = String(input);
  if (typeof input !== "string") return null;
  const s = input.trim().replace(/^£/, "").replace(/,/g, "");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return null;
  const [p, d = ""] = s.split(".");
  return Number(p) * 100 + Number(d.padEnd(2, "0"));
}

export function penceToInput(pence: number | null | undefined): string {
  if (pence == null) return "";
  return `${Math.floor(pence / 100)}.${String(pence % 100).padStart(2, "0")}`;
}

const dateFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", year: "numeric" });
const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });
const shortFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "numeric", month: "short" });

export function fmtDate(ms: number | null | undefined): string {
  return ms == null ? "—" : dateFmt.format(ms);
}
export function fmtTime(ms: number | null | undefined): string {
  return ms == null ? "—" : timeFmt.format(ms);
}
export function fmtDateTime(ms: number | null | undefined): string {
  return ms == null ? "—" : `${dateFmt.format(ms)}, ${timeFmt.format(ms)}`;
}
export function fmtShort(ms: number | null | undefined): string {
  return ms == null ? "—" : `${shortFmt.format(ms)}, ${timeFmt.format(ms)}`;
}

export function minutesLabel(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}
export function parseMinutes(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const v = Number(m[1]) * 60 + Number(m[2]);
  return Number(m[1]) <= 24 && Number(m[2]) < 60 && v <= 1440 ? v : null;
}

export function durationLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h ? `${h} hr${h > 1 ? "s" : ""}` : "", m ? `${m} min` : ""].filter(Boolean).join(" ") || "0 min";
}

export function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s} seconds ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Local London calendar parts for an instant. */
export function londonParts(ms: number): { date: string; weekday: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short",
  }).formatToParts(ms);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const hour = Number(get("hour")) % 24;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday")),
    minutes: hour * 60 + Number(get("minute")),
  };
}

/** Convert a London wall-clock date (YYYY-MM-DD) and minutes-past-midnight to a UTC instant. */
export function londonToMs(date: string, minutes: number): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [y, mo, d] = date.split("-").map(Number);
  const guess = Date.UTC(y, mo - 1, d, 0, minutes);
  if (Number.isNaN(guess)) return null;
  for (const offset of [0, 60]) {
    const candidate = guess - offset * 60000;
    const p = londonParts(candidate);
    if (p.date === date && p.minutes === minutes % 1440) return candidate;
  }
  return guess; // non-existent local time during the spring-forward hour
}

export function weekdayOfDate(date: string): number {
  const [y, mo, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

export function fmtSlot(date: string, startMin: number, endMin: number): string {
  const [y, mo, d] = date.split("-").map(Number);
  const label = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(Date.UTC(y, mo - 1, d));
  return `${label}, ${minutesLabel(startMin)}–${minutesLabel(endMin)}`;
}

const POSTCODE_RE = /^([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})$/;
/** Normalise a UK postcode to "OUT INW" form, or null if the format is invalid. */
export function normalisePostcode(input: string): { postcode: string; outward: string } | null {
  const m = POSTCODE_RE.exec(input.trim().toUpperCase());
  return m ? { postcode: `${m[1]} ${m[2]}`, outward: m[1] } : null;
}

/** Great-circle distance in miles. Straight-line only — never present as travel time. */
export function milesBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

export const BOOKING_STATUS: Record<string, string> = {
  matching: "Finding a provider",
  unassigned: "With our team",
  quote_requested: "Awaiting quotes",
  quoted: "Quotes to compare",
  accepted: "Payment due",
  awaiting_approval: "Approve new provider", // a paid booking whose replacement provider the customer hasn't approved yet
  confirmed: "Confirmed",
  en_route: "Provider on the way",
  in_progress: "In progress",
  completed: "Completed",
  cancelled: "Cancelled",
  disputed: "Under review",
};
/** The four ways to book, derived from what the request asks for. */
export const bookingKind = (b: { urgent: boolean | number; pricing_type: string | null; timing: string }) =>
  b.urgent ? "Emergency" : b.pricing_type === "quote" ? "Quotation" : b.timing === "asap" ? "Instant" : "Scheduled";

/** How soon a provider can say they will arrive for an as-soon-as-possible job. */
export const ARRIVAL_CHOICES = [15, 30, 45, 60, 90, 120, 180, 240, 480, 1440];

/** True when free text gives away a phone number, email address or web link. Amounts, dates and postcodes are fine. */
export function containsContact(text: string | null | undefined): boolean {
  if (!text) return false;
  if (/[^\s@]+\s?@\s?[^\s@]+\.[a-z]{2,}/i.test(text) || /(https?:\/\/|www\.)\S+/i.test(text) || /\b[a-z0-9-]+\.(com|co\.uk|uk|org|net|io)\b/i.test(text)) return true;
  return (text.match(/(?:\+44|\(?0)[\d\s().-]{8,}/g) ?? []).some((m) => { const n = m.replace(/\D/g, "").length; return n >= 10 && n <= 14; });
}

export const ORDER_STATUS: Record<string, string> = {
  pending_payment: "Awaiting payment",
  placed: "Placed",
  assigned: "Shopper assigned",
  shopping: "Shopping in store",
  awaiting_substitution: "Needs your decision",
  purchased: "Purchased",
  en_route: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
};
export const PAYMENT_STATUS: Record<string, string> = {
  unpaid: "Unpaid",
  paid: "Paid",
  partially_refunded: "Partly refunded",
  refunded: "Refunded",
};
export function label(s: string): string {
  return s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** Public URL for a stored upload key: public media under /media, access-checked files under /files. */
export const fileUrl = (key: string) => (key.startsWith("public/") ? `/media/${key.slice(7)}` : `/files/${key.slice(8)}`);
