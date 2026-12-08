// Provider applications, profiles, listings, availability, public discovery and match eligibility.
import { londonParts, milesBetween, normalisePostcode, parseMinutes } from "~/shared/format";
import { AppError, all, areaCovers, bad, forbidden, like, newId, notFound, one, page, parseJson, run, stmt, type Ctx } from "./core";

// Postcodes -------------------------------------------------------------------
export interface Geo { postcode: string; outward: string; lat: number | null; lng: number | null }

/** Validate a UK postcode. Format is always checked; existence and coordinates come from the open postcodes.io dataset when reachable. */
export async function lookupPostcode(ctx: Pick<Ctx, "env">, input: string): Promise<Geo> {
  const norm = normalisePostcode(input);
  if (!norm) throw bad("Enter a valid UK postcode.", { postcode: "Enter a full UK postcode, e.g. RM9 5XX." });
  const base = ctx.env.POSTCODE_LOOKUP_URL;
  if (!base) return { ...norm, lat: null, lng: null };
  try {
    const res = await fetch(`${base}/postcodes/${encodeURIComponent(norm.postcode)}`, { signal: AbortSignal.timeout(3500) });
    if (res.status === 404) throw bad("We couldn't find that postcode.", { postcode: "Postcode not recognised." });
    if (!res.ok) return { ...norm, lat: null, lng: null };
    const json = (await res.json()) as { result?: { latitude?: number; longitude?: number } };
    return { ...norm, lat: json.result?.latitude ?? null, lng: json.result?.longitude ?? null };
  } catch (e) {
    if (e instanceof AppError) throw e;
    return { ...norm, lat: null, lng: null }; // lookup service unreachable: accept the validated format
  }
}

export function parseAreas(input: string | null): string[] {
  if (!input) return [];
  const out = new Set<string>();
  for (const raw of input.toUpperCase().split(/[\s,;]+/)) {
    if (!raw) continue;
    if (!/^[A-Z]{1,2}(\d[A-Z\d]?)?$/.test(raw)) throw bad(`"${raw}" isn't a postcode area. Use areas like RM, IG11 or E6.`, { areas: "Use postcode areas such as RM, IG11, E6." });
    out.add(raw);
  }
  if (out.size > 60) throw bad("Too many areas — use broader postcode areas.", { areas: "At most 60 areas." });
  return [...out];
}

// Categories ------------------------------------------------------------------
export interface CategoryRow {
  id: string; parent_id: string | null; slug: string; name: string; description: string | null; kind: "service" | "retail"; icon: string | null;
  regulated: number; required_checks: string | null; active: number; bookings_enabled: number; sort: number;
}
export const listCategories = (db: D1Database, kind: "service" | "retail", includeInactive = false) =>
  all<CategoryRow>(db, `SELECT * FROM categories WHERE kind = ? ${includeInactive ? "" : "AND active = 1"} ORDER BY sort, name`, kind);

// Applications ----------------------------------------------------------------
export interface ProviderApplication {
  type: "individual" | "company"; display_name: string; legal_name: string; company_number: string | null; bio: string | null;
  phone: string; base_postcode: string; uk_wide: boolean; areas: string | null; category_ids: string[];
}

async function assertApplicableCategories(ctx: Ctx, ids: string[]) {
  if (!ids.length) throw bad("Choose at least one service category.", { category_ids: "Choose at least one." });
  if (ids.length > 30) throw bad("Too many categories selected.");
  const rows = await all<{ id: string; parent_id: string | null; regulated: number; parent_regulated: number | null }>(
    ctx.db,
    `SELECT c.id, c.parent_id, c.regulated, p.regulated AS parent_regulated FROM categories c LEFT JOIN categories p ON p.id = c.parent_id
     WHERE c.kind = 'service' AND c.active = 1 AND c.id IN (${ids.map(() => "?").join(",")})`,
    ...ids,
  );
  // Applications are per top-level category, plus any individually regulated subcategory (e.g. gas).
  const ok = rows.filter((r) => r.parent_id === null || (r.regulated === 1 && r.parent_regulated === 0));
  if (ok.length !== ids.length) throw bad("One of the selected categories isn't available.");
}

export async function applyProvider(ctx: Ctx, input: ProviderApplication) {
  const user = ctx.user!;
  const geo = await lookupPostcode(ctx, input.base_postcode);
  const areas = parseAreas(input.areas);
  if (!input.uk_wide && areas.length === 0) throw bad("Tell us where you work: add postcode areas or choose UK-wide.", { areas: "Add at least one area." });
  if (input.type === "company" && !input.company_number) throw bad("Enter your company registration number.", { company_number: "Required for companies." });
  const ids = [...new Set(input.category_ids)];
  await assertApplicableCategories(ctx, ids);
  const existing = await one<{ status: string }>(ctx.db, "SELECT status FROM provider_profiles WHERE user_id = ?", user.id);
  if (existing && existing.status !== "rejected") throw bad("You already have a provider application.");
  const fields = [input.type, input.display_name, input.legal_name, input.company_number, input.bio, input.phone, geo.postcode, geo.lat, geo.lng, input.uk_wide ? 1 : 0, JSON.stringify(areas)] as const;
  const stmts = [
    existing
      ? stmt(ctx.db, "UPDATE provider_profiles SET type=?, display_name=?, legal_name=?, company_number=?, bio=?, phone=?, base_postcode=?, lat=?, lng=?, uk_wide=?, areas=?, status='pending', review_reason=NULL, submitted_at=?, updated_at=? WHERE user_id=?", ...fields, ctx.now, ctx.now, user.id)
      : stmt(ctx.db, "INSERT INTO provider_profiles (type, display_name, legal_name, company_number, bio, phone, base_postcode, lat, lng, uk_wide, areas, submitted_at, updated_at, user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)", ...fields, ctx.now, ctx.now, user.id),
    ...ids.map((id) => stmt(ctx.db, "INSERT INTO provider_categories (provider_id, category_id) VALUES (?,?) ON CONFLICT(provider_id, category_id) DO UPDATE SET status = CASE WHEN status = 'rejected' THEN 'pending' ELSE status END", user.id, id)),
  ];
  await ctx.db.batch(stmts);
  return {};
}

export async function requestCategory(ctx: Ctx, input: { category_id: string }) {
  await assertApplicableCategories(ctx, [input.category_id]);
  const p = await one(ctx.db, "SELECT 1 FROM provider_profiles WHERE user_id = ?", ctx.user!.id);
  if (!p) throw bad("Submit a provider application first.");
  await run(ctx.db, "INSERT INTO provider_categories (provider_id, category_id) VALUES (?,?) ON CONFLICT(provider_id, category_id) DO UPDATE SET status = CASE WHEN status = 'rejected' THEN 'pending' ELSE status END", ctx.user!.id, input.category_id);
  return {};
}

export const DOCUMENT_KINDS: Record<"provider" | "driver", Record<string, string>> = {
  provider: { identity: "Photo ID", address: "Proof of address", insurance: "Insurance certificate", qualification: "Qualification or certificate", licence: "Licence or registration", dbs: "DBS certificate", other: "Other evidence" },
  driver: { identity: "Photo ID", driving_licence: "Driving licence", vehicle_insurance: "Vehicle insurance (business use)", right_to_work: "Right to work evidence", dbs: "DBS certificate", other: "Other evidence" },
};

export async function addDocument(ctx: Ctx, input: { context: "provider" | "driver"; kind: string; upload_key: string; expires_on: string | null }) {
  const user = ctx.user!;
  if (!(input.kind in DOCUMENT_KINDS[input.context])) throw bad("Choose a document type.", { kind: "Choose a type." });
  const profile = await one(ctx.db, `SELECT 1 FROM ${input.context === "provider" ? "provider_profiles" : "driver_profiles"} WHERE user_id = ?`, user.id);
  if (!profile) throw bad("Submit your application before adding documents.");
  let expires: number | null = null;
  if (input.expires_on) {
    expires = Date.parse(`${input.expires_on}T23:59:59Z`);
    if (Number.isNaN(expires)) throw bad("Enter a valid expiry date.", { expires_on: "Invalid date." });
    if (expires < ctx.now) throw bad("This document has already expired.", { expires_on: "Already expired." });
  }
  const id = newId("doc");
  const claimed = await run(ctx.db, "UPDATE uploads SET entity_type = 'document', entity_id = ? WHERE key = ? AND user_id = ? AND purpose = 'document' AND entity_id IS NULL", id, input.upload_key, user.id);
  if (!claimed) throw bad("Upload the file again.", { upload_key: "Upload required." });
  await run(ctx.db, "INSERT INTO documents (id, user_id, context, kind, upload_key, expires_at, created_at) VALUES (?,?,?,?,?,?,?)", id, user.id, input.context, input.kind, input.upload_key, expires, ctx.now);
  return { id };
}

export async function updateProviderProfile(ctx: Ctx, input: { display_name: string; bio: string | null; phone: string; base_postcode: string; uk_wide: boolean; areas: string | null; avatar_key: string | null }) {
  const user = ctx.user!;
  const current = await one<{ status: string; base_postcode: string; lat: number | null; lng: number | null; avatar_key: string | null }>(ctx.db, "SELECT status, base_postcode, lat, lng, avatar_key FROM provider_profiles WHERE user_id = ?", user.id);
  if (!current) throw notFound();
  if (current.status === "suspended" || current.status === "rejected") throw forbidden("This provider account can't be edited.");
  const areas = parseAreas(input.areas);
  if (!input.uk_wide && areas.length === 0) throw bad("Add postcode areas or choose UK-wide.", { areas: "Add at least one area." });
  const norm = normalisePostcode(input.base_postcode);
  const geo = norm && norm.postcode === current.base_postcode ? { ...norm, lat: current.lat, lng: current.lng } : await lookupPostcode(ctx, input.base_postcode);
  let avatar = current.avatar_key;
  if (input.avatar_key && input.avatar_key !== current.avatar_key) {
    const ok = await run(ctx.db, "UPDATE uploads SET entity_type = 'provider', entity_id = ? WHERE key = ? AND user_id = ? AND purpose = 'avatar'", user.id, input.avatar_key, user.id);
    if (!ok) throw bad("Upload the image again.");
    avatar = input.avatar_key;
  }
  await run(ctx.db, "UPDATE provider_profiles SET display_name=?, bio=?, phone=?, base_postcode=?, lat=?, lng=?, uk_wide=?, areas=?, avatar_key=?, updated_at=? WHERE user_id=?",
    input.display_name, input.bio, input.phone, geo.postcode, geo.lat, geo.lng, input.uk_wide ? 1 : 0, JSON.stringify(areas), avatar, ctx.now, user.id);
  return {};
}

export async function setProviderFlags(ctx: Ctx, input: { online?: boolean; auto_accept?: boolean }) {
  const user = ctx.user!;
  if (input.online !== undefined) await run(ctx.db, "UPDATE provider_profiles SET online = ?, updated_at = ? WHERE user_id = ?", input.online ? 1 : 0, ctx.now, user.id);
  if (input.auto_accept !== undefined) await run(ctx.db, "UPDATE provider_profiles SET auto_accept = ?, updated_at = ? WHERE user_id = ?", input.auto_accept ? 1 : 0, ctx.now, user.id);
  return {};
}

export async function saveAvailability(ctx: Ctx, input: { hours: { weekday: number; start: string; end: string }[] }) {
  const user = ctx.user!;
  const rows: [number, number, number][] = [];
  for (const h of input.hours) {
    const s = parseMinutes(h.start);
    const e = parseMinutes(h.end);
    if (s == null || e == null || e <= s) throw bad("Each day needs a start time before its end time.");
    rows.push([h.weekday, s, e]);
  }
  for (const [wd, s, e] of rows) {
    if (rows.some(([wd2, s2, e2]) => wd2 === wd && (s2 !== s || e2 !== e) && s2 < e && e2 > s)) throw bad("Working hours on the same day can't overlap.");
  }
  await ctx.db.batch([
    stmt(ctx.db, "DELETE FROM availability WHERE provider_id = ?", user.id),
    ...rows.map(([wd, s, e]) => stmt(ctx.db, "INSERT OR IGNORE INTO availability (provider_id, weekday, start_min, end_min) VALUES (?,?,?,?)", user.id, wd, s, e)),
  ]);
  return {};
}

export async function addBlock(ctx: Ctx, input: { start_at: number; end_at: number; note: string | null }) {
  if (input.end_at <= input.start_at) throw bad("The end must be after the start.");
  if (input.end_at < ctx.now) throw bad("That time has already passed.");
  await run(ctx.db, "INSERT INTO provider_blocks (id, provider_id, start_at, end_at, note) VALUES (?,?,?,?,?)", newId("blk"), ctx.user!.id, input.start_at, input.end_at, input.note);
  return {};
}
export async function removeBlock(ctx: Ctx, input: { id: string }) {
  await run(ctx.db, "DELETE FROM provider_blocks WHERE id = ? AND provider_id = ?", input.id, ctx.user!.id);
  return {};
}

// Listings --------------------------------------------------------------------
export interface ListingInput {
  id: string | null; category_id: string; title: string; description: string; pricing_type: "fixed" | "hourly" | "quote";
  price_pence: number | null; min_minutes: number | null; duration_minutes: number; urgent_available: boolean; urgent_price_pence: number | null;
  allow_manual: boolean; allow_auto: boolean; image_key: string | null;
}

const APPROVED_FOR_CATEGORY = `EXISTS (SELECT 1 FROM provider_categories x WHERE x.provider_id = l.provider_id AND x.status = 'approved'
  AND (x.expires_at IS NULL OR x.expires_at > ?) AND (x.category_id = c.id OR (x.category_id = c.parent_id AND (c.regulated = 0 OR pc.regulated = 1))))`;

/** Can this provider list in this category right now? */
async function categoryApproval(ctx: Ctx, providerId: string, categoryId: string): Promise<boolean> {
  const row = await one(
    ctx.db,
    `SELECT 1 FROM categories c LEFT JOIN categories pc ON pc.id = c.parent_id, (SELECT ? AS provider_id) l
     WHERE c.id = ? AND c.kind = 'service' AND c.active = 1 AND ${APPROVED_FOR_CATEGORY}`,
    providerId, categoryId, ctx.now,
  );
  return Boolean(row);
}

export async function saveListing(ctx: Ctx, input: ListingInput) {
  const user = ctx.user!;
  if (!(await categoryApproval(ctx, user.id, input.category_id))) throw bad("You aren't approved for that category yet.", { category_id: "Not approved for this category." });
  if (input.pricing_type !== "quote" && !input.price_pence) throw bad("Enter your price.", { price_gbp: "Required." });
  if (!input.allow_manual && !input.allow_auto) throw bad("Allow at least one booking method.");
  if (input.duration_minutes < 15 || input.duration_minutes > 24 * 60) throw bad("Typical duration must be between 15 minutes and 24 hours.", { duration_minutes: "15 minutes to 24 hours." });
  if (input.pricing_type === "hourly" && input.min_minutes != null && (input.min_minutes < 30 || input.min_minutes % 30 !== 0)) throw bad("Minimum duration must be in half-hour steps.", { min_hours: "Use half-hour steps." });
  const price = input.pricing_type === "quote" ? null : input.price_pence;
  const urgentPrice = input.urgent_available && input.pricing_type !== "quote" ? input.urgent_price_pence : null;
  const minMinutes = input.pricing_type === "hourly" ? (input.min_minutes ?? 60) : null;
  let id = input.id;
  if (id) {
    const existing = await one<{ status: string; image_key: string | null }>(ctx.db, "SELECT status, image_key FROM listings WHERE id = ? AND provider_id = ?", id, user.id);
    if (!existing) throw notFound();
    if (existing.status === "suspended") throw forbidden("This listing has been suspended by SoConvenient. Contact support.");
    await run(ctx.db, "UPDATE listings SET category_id=?, title=?, description=?, pricing_type=?, price_pence=?, min_minutes=?, duration_minutes=?, urgent_available=?, urgent_price_pence=?, allow_manual=?, allow_auto=?, updated_at=? WHERE id=?",
      input.category_id, input.title, input.description, input.pricing_type, price, minMinutes, input.duration_minutes, input.urgent_available ? 1 : 0, urgentPrice, input.allow_manual ? 1 : 0, input.allow_auto ? 1 : 0, ctx.now, id);
  } else {
    id = newId("lst");
    await run(ctx.db, "INSERT INTO listings (id, provider_id, category_id, title, description, pricing_type, price_pence, min_minutes, duration_minutes, urgent_available, urgent_price_pence, allow_manual, allow_auto, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      id, user.id, input.category_id, input.title, input.description, input.pricing_type, price, minMinutes, input.duration_minutes, input.urgent_available ? 1 : 0, urgentPrice, input.allow_manual ? 1 : 0, input.allow_auto ? 1 : 0, ctx.now, ctx.now);
  }
  if (input.image_key) {
    const ok = await run(ctx.db, "UPDATE uploads SET entity_type = 'listing', entity_id = ? WHERE key = ? AND user_id = ? AND purpose = 'listing'", id, input.image_key, user.id);
    if (ok) await run(ctx.db, "UPDATE listings SET image_key = ? WHERE id = ?", input.image_key, id);
  }
  return { id };
}

export async function setListingPublished(ctx: Ctx, input: { id: string; publish: boolean }) {
  const user = ctx.user!;
  const l = await one<{ status: string; category_id: string }>(ctx.db, "SELECT status, category_id FROM listings WHERE id = ? AND provider_id = ?", input.id, user.id);
  if (!l) throw notFound();
  if (l.status === "suspended") throw forbidden("This listing has been suspended by SoConvenient.");
  if (input.publish && !(await categoryApproval(ctx, user.id, l.category_id))) throw bad("Your approval for this category is missing or has expired.");
  await run(ctx.db, "UPDATE listings SET status = ?, updated_at = ? WHERE id = ?", input.publish ? "published" : "draft", ctx.now, input.id);
  return {};
}

// Public discovery ----------------------------------------------------------------
const PUBLIC_FROM = `FROM listings l
  JOIN provider_profiles p ON p.user_id = l.provider_id
  JOIN users u ON u.id = p.user_id
  JOIN categories c ON c.id = l.category_id
  LEFT JOIN categories pc ON pc.id = c.parent_id
  WHERE l.status = 'published' AND p.status = 'approved' AND u.status = 'active' AND c.active = 1 AND (pc.id IS NULL OR pc.active = 1)
  AND ${APPROVED_FOR_CATEGORY}`;
const BOOKABLE = "AND c.bookings_enabled = 1 AND (pc.id IS NULL OR pc.bookings_enabled = 1)";
const LISTING_COLS = `l.id, l.title, l.description, l.pricing_type, l.price_pence, l.min_minutes, l.duration_minutes, l.urgent_available, l.urgent_price_pence,
  l.allow_manual, l.allow_auto, l.image_key, l.provider_id, c.id AS category_id, c.name AS category_name, c.slug AS category_slug, pc.name AS parent_name, pc.slug AS parent_slug,
  (c.bookings_enabled = 1 AND (pc.id IS NULL OR pc.bookings_enabled = 1)) AS bookable,
  p.display_name, p.type AS provider_type, p.avatar_key, p.uk_wide, p.areas, p.online, p.lat, p.lng,
  (SELECT AVG(r.rating) FROM reviews r WHERE r.provider_id = p.user_id AND r.status = 'published') AS rating,
  (SELECT COUNT(*) FROM reviews r WHERE r.provider_id = p.user_id AND r.status = 'published') AS review_count`;

export interface PublicListing {
  id: string; title: string; description: string; pricing_type: "fixed" | "hourly" | "quote"; price_pence: number | null; min_minutes: number | null; duration_minutes: number;
  urgent_available: number; urgent_price_pence: number | null; allow_manual: number; allow_auto: number; image_key: string | null; provider_id: string;
  category_id: string; category_name: string; category_slug: string; parent_name: string | null; parent_slug: string | null; bookable: number;
  display_name: string; provider_type: string; avatar_key: string | null; uk_wide: number; areas: string; online: number; lat: number | null; lng: number | null;
  rating: number | null; review_count: number; miles?: number | null;
}

export interface ListingSearch { category?: string | null; q?: string | null; postcode?: string | null; pricing?: string | null; urgent?: boolean; online?: boolean; sort?: string | null; page?: number | null }

export async function searchListings(ctx: Ctx, f: ListingSearch) {
  const where: string[] = [];
  const args: (string | number)[] = [ctx.now];
  if (f.category) {
    where.push("(c.slug = ? OR pc.slug = ?)");
    args.push(f.category, f.category);
  }
  if (f.q) {
    where.push("(l.title LIKE ? ESCAPE '\\' OR l.description LIKE ? ESCAPE '\\' OR p.display_name LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')");
    const t = like(f.q.slice(0, 80));
    args.push(t, t, t, t);
  }
  if (f.pricing === "fixed" || f.pricing === "hourly" || f.pricing === "quote") {
    where.push("l.pricing_type = ?");
    args.push(f.pricing);
  }
  if (f.urgent) where.push("l.urgent_available = 1");
  if (f.online) where.push("p.online = 1");
  let rows = await all<PublicListing>(ctx.db, `SELECT ${LISTING_COLS} ${PUBLIC_FROM} ${where.map((w) => `AND ${w}`).join(" ")} ORDER BY l.created_at DESC LIMIT 300`, ...args);
  let area: { outward: string; lat: number | null; lng: number | null } | null = null;
  if (f.postcode) {
    const norm = normalisePostcode(f.postcode);
    const outward = norm?.outward ?? (/^[A-Z]{1,2}\d[A-Z\d]?$/.test(f.postcode.trim().toUpperCase()) ? f.postcode.trim().toUpperCase() : null);
    if (outward) {
      const geo = norm ? await lookupPostcode(ctx, norm.postcode).catch(() => null) : null;
      area = { outward, lat: geo?.lat ?? null, lng: geo?.lng ?? null };
      rows = rows.filter((r) => r.uk_wide === 1 || areaCovers(parseJson<string[]>(r.areas, []), outward));
    }
  }
  for (const r of rows) r.miles = area?.lat != null && area.lng != null && r.lat != null && r.lng != null ? milesBetween({ lat: area.lat, lng: area.lng }, { lat: r.lat, lng: r.lng }) : null;
  const price = (r: PublicListing) => r.price_pence ?? Number.MAX_SAFE_INTEGER;
  if (f.sort === "price") rows.sort((a, b) => price(a) - price(b));
  else if (f.sort === "rating") rows.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || b.review_count - a.review_count);
  else if (f.sort === "distance" && area?.lat != null) rows.sort((a, b) => (a.miles ?? 1e9) - (b.miles ?? 1e9));
  const pg = page(f, 12);
  return { items: rows.slice(pg.offset, pg.offset + pg.limit).map(stripPrivate), total: rows.length, page: pg.page, pageSize: pg.size, areaUnderstood: f.postcode ? Boolean(area) : null };
}

// Provider base coordinates are used for ranking only and are never sent to the browser.
function stripPrivate(r: PublicListing) {
  const { lat: _lat, lng: _lng, ...rest } = r;
  return { ...rest, areas: parseJson<string[]>(r.areas, []) };
}

export async function getPublicListing(ctx: Ctx, id: string) {
  const row = await one<PublicListing>(ctx.db, `SELECT ${LISTING_COLS} ${PUBLIC_FROM} AND l.id = ?`, ctx.now, id);
  return row ? stripPrivate(row) : null;
}

export async function getPublicProvider(ctx: Ctx, providerId: string) {
  const profile = await one<{ user_id: string; display_name: string; type: string; bio: string | null; avatar_key: string | null; uk_wide: number; areas: string; online: number; reviewed_at: number | null }>(
    ctx.db,
    `SELECT p.user_id, p.display_name, p.type, p.bio, p.avatar_key, p.uk_wide, p.areas, p.online, p.reviewed_at
     FROM provider_profiles p JOIN users u ON u.id = p.user_id WHERE p.user_id = ? AND p.status = 'approved' AND u.status = 'active'`,
    providerId,
  );
  if (!profile) return null;
  const [listings, reviews, stats, categories] = await Promise.all([
    all<PublicListing>(ctx.db, `SELECT ${LISTING_COLS} ${PUBLIC_FROM} AND l.provider_id = ? ORDER BY l.created_at DESC LIMIT 50`, ctx.now, providerId),
    all<{ id: string; rating: number; body: string | null; created_at: number; author: string; listing_title: string | null }>(
      ctx.db,
      `SELECT r.id, r.rating, r.body, r.created_at, substr(u.name, 1, instr(u.name || ' ', ' ') - 1) AS author, l.title AS listing_title
       FROM reviews r JOIN users u ON u.id = r.customer_id LEFT JOIN listings l ON l.id = r.listing_id
       WHERE r.provider_id = ? AND r.status = 'published' ORDER BY r.created_at DESC LIMIT 30`,
      providerId,
    ),
    one<{ rating: number | null; review_count: number; completed: number }>(
      ctx.db,
      `SELECT (SELECT AVG(rating) FROM reviews WHERE provider_id = ?1 AND status = 'published') AS rating,
        (SELECT COUNT(*) FROM reviews WHERE provider_id = ?1 AND status = 'published') AS review_count,
        (SELECT COUNT(*) FROM bookings WHERE provider_id = ?1 AND status = 'completed') AS completed`,
      providerId,
    ),
    // Shows only what staff have actually reviewed and approved, with any evidence expiry.
    all<{ name: string; regulated: number; expires_at: number | null }>(
      ctx.db,
      `SELECT c.name, c.regulated, x.expires_at FROM provider_categories x JOIN categories c ON c.id = x.category_id
       WHERE x.provider_id = ? AND x.status = 'approved' AND (x.expires_at IS NULL OR x.expires_at > ?) AND c.active = 1 ORDER BY c.sort`,
      providerId, ctx.now,
    ),
  ]);
  return { profile: { ...profile, areas: parseJson<string[]>(profile.areas, []) }, listings: listings.map(stripPrivate), reviews, stats: stats!, categories };
}

// Matching eligibility ---------------------------------------------------------------
export const ACTIVE_BOOKING_STATUSES = "('quote_requested','quoted','accepted','confirmed','en_route','in_progress')";

export interface MatchRequest {
  outward: string; lat: number | null; lng: number | null; startAt: number; timing: "asap" | "scheduled"; urgent: boolean; hoursX2: number | null;
}
export interface Candidate {
  listing_id: string; provider_id: string; pricing_type: "fixed" | "hourly" | "quote"; unit_price_pence: number | null; duration_minutes: number;
  auto_accept: number; rating: number | null; miles: number | null; end_at: number; title: string; display_name: string;
}
interface CandidateRow extends PublicListing { auto_accept: number; hours: string | null }

/** Minutes the booking occupies in the provider's calendar. */
export const bookingMinutes = (l: { pricing_type: string; duration_minutes: number }, hoursX2: number | null) =>
  l.pricing_type === "hourly" && hoursX2 ? hoursX2 * 30 : l.duration_minutes;

/**
 * Real, currently eligible providers for a request: approved account and category, bookable category,
 * area, working hours or online status, no calendar clash, and the customer's price ceiling.
 * Deterministic ranking: nearest (straight-line, when both locations are known), then rating, price, id.
 */
export async function findCandidates(
  ctx: Ctx, req: MatchRequest,
  filter: { listingId?: string; categoryId?: string; basis?: "fixed" | "hourly" | "quote" | null; maxPricePence?: number | null; mode: "manual" | "auto"; excludeProviders?: string[] },
): Promise<Candidate[]> {
  const where: string[] = [filter.mode === "manual" ? "l.allow_manual = 1" : "l.allow_auto = 1"];
  const args: (string | number | null)[] = [ctx.now];
  if (filter.listingId) {
    where.push("l.id = ?");
    args.push(filter.listingId);
  }
  if (filter.categoryId) {
    where.push("(c.id = ? OR c.parent_id = ?)");
    args.push(filter.categoryId, filter.categoryId);
  }
  if (filter.basis) {
    where.push("l.pricing_type = ?");
    args.push(filter.basis);
  }
  if (req.urgent) where.push("l.urgent_available = 1");
  if (req.timing === "asap") where.push("p.online = 1");
  const endExpr = "(? + CASE WHEN l.pricing_type = 'hourly' AND ? IS NOT NULL THEN ? * 1800000 ELSE l.duration_minutes * 60000 END)";
  const clash = (table: string, extra: string) => `NOT EXISTS (SELECT 1 FROM ${table} k WHERE k.provider_id = l.provider_id ${extra} AND k.start_at < ${endExpr} AND k.end_at > ?)`;
  const clashArgs = [req.startAt, req.hoursX2, req.hoursX2, req.startAt];
  where.push(clash("bookings", `AND k.status IN ${ACTIVE_BOOKING_STATUSES}`), clash("provider_blocks", ""));
  args.push(...clashArgs, ...clashArgs);
  const rows = await all<CandidateRow>(
    ctx.db,
    `SELECT ${LISTING_COLS}, p.auto_accept,
      (SELECT group_concat(a.weekday || ':' || a.start_min || ':' || a.end_min, '|') FROM availability a WHERE a.provider_id = p.user_id) AS hours
     ${PUBLIC_FROM} ${BOOKABLE} ${where.map((w) => `AND ${w}`).join(" ")} LIMIT 200`,
    ...args,
  );
  const exclude = new Set(filter.excludeProviders ?? []);
  const best = new Map<string, Candidate>();
  for (const r of rows) {
    if (exclude.has(r.provider_id)) continue;
    if (r.uk_wide !== 1 && !areaCovers(parseJson<string[]>(r.areas, []), req.outward)) continue;
    const minutes = bookingMinutes(r, req.hoursX2);
    if (r.pricing_type === "hourly") {
      if (!req.hoursX2 || minutes < (r.min_minutes ?? 30)) continue;
    }
    const endAt = req.startAt + minutes * 60000;
    if (req.timing === "scheduled" && !withinWorkingHours(r.hours, req.startAt, endAt)) continue;
    const unit = r.pricing_type === "quote" ? null : req.urgent && r.urgent_price_pence ? r.urgent_price_pence : r.price_pence;
    if (filter.maxPricePence != null && unit != null && unit > filter.maxPricePence) continue;
    const miles = req.lat != null && req.lng != null && r.lat != null && r.lng != null ? milesBetween({ lat: req.lat, lng: req.lng }, { lat: r.lat, lng: r.lng }) : null;
    const cand: Candidate = { listing_id: r.id, provider_id: r.provider_id, pricing_type: r.pricing_type, unit_price_pence: unit, duration_minutes: minutes, auto_accept: r.auto_accept, rating: r.rating, miles, end_at: endAt, title: r.title, display_name: r.display_name };
    const prior = best.get(r.provider_id);
    if (!prior || (cand.unit_price_pence ?? 0) < (prior.unit_price_pence ?? 0)) best.set(r.provider_id, cand);
  }
  return [...best.values()].sort(
    (a, b) => (a.miles ?? 1e9) - (b.miles ?? 1e9) || (b.rating ?? 0) - (a.rating ?? 0) || (a.unit_price_pence ?? 0) - (b.unit_price_pence ?? 0) || a.listing_id.localeCompare(b.listing_id),
  );
}

/** The whole job must sit inside one of the provider's working-hours intervals (Europe/London). */
export function withinWorkingHours(hours: string | null, startAt: number, endAt: number): boolean {
  if (!hours) return false;
  const start = londonParts(startAt);
  const durationMin = Math.round((endAt - startAt) / 60000);
  return hours.split("|").some((h) => {
    const [wd, s, e] = h.split(":").map(Number);
    return wd === start.weekday && start.minutes >= s && start.minutes + durationMin <= e;
  });
}

// Provider workspace reads ----------------------------------------------------------------
export async function getProviderWorkspace(ctx: Ctx) {
  const user = ctx.user!;
  const profile = await one<Record<string, unknown> & { areas: string; status: string }>(ctx.db, "SELECT * FROM provider_profiles WHERE user_id = ?", user.id);
  if (!profile) return null;
  const [categories, documents, availability, blocks] = await Promise.all([
    all<{ category_id: string; name: string; status: string; expires_at: number | null; note: string | null; regulated: number; required_checks: string | null }>(
      ctx.db, "SELECT x.category_id, c.name, x.status, x.expires_at, x.note, c.regulated, c.required_checks FROM provider_categories x JOIN categories c ON c.id = x.category_id WHERE x.provider_id = ? ORDER BY c.sort", user.id),
    all<{ id: string; kind: string; status: string; expires_at: number | null; note: string | null; created_at: number; upload_key: string; filename: string | null }>(
      ctx.db, "SELECT d.id, d.kind, d.status, d.expires_at, d.note, d.created_at, d.upload_key, up.filename FROM documents d JOIN uploads up ON up.key = d.upload_key WHERE d.user_id = ? AND d.context = 'provider' ORDER BY d.created_at DESC", user.id),
    all<{ weekday: number; start_min: number; end_min: number }>(ctx.db, "SELECT weekday, start_min, end_min FROM availability WHERE provider_id = ? ORDER BY weekday, start_min", user.id),
    all<{ id: string; start_at: number; end_at: number; note: string | null }>(ctx.db, "SELECT * FROM provider_blocks WHERE provider_id = ? AND end_at > ? ORDER BY start_at LIMIT 100", user.id, ctx.now),
  ]);
  return { profile: { ...profile, areas: parseJson<string[]>(profile.areas, []) }, categories, documents, availability, blocks };
}

export async function listOwnListings(ctx: Ctx) {
  return all<{ id: string; title: string; status: string; pricing_type: string; price_pence: number | null; category_name: string; moderation_note: string | null; updated_at: number; category_ok: number }>(
    ctx.db,
    `SELECT l.id, l.title, l.status, l.pricing_type, l.price_pence, c.name AS category_name, l.moderation_note, l.updated_at, (${APPROVED_FOR_CATEGORY}) AS category_ok
     FROM listings l JOIN categories c ON c.id = l.category_id LEFT JOIN categories pc ON pc.id = c.parent_id WHERE l.provider_id = ? ORDER BY l.updated_at DESC`,
    ctx.now, ctx.user!.id,
  );
}

export async function getOwnListing(ctx: Ctx, id: string) {
  return one<Record<string, unknown>>(ctx.db, "SELECT * FROM listings WHERE id = ? AND provider_id = ?", id, ctx.user!.id);
}

/** Categories this provider may currently list in (approved and unexpired), including subcategories. */
export async function listableCategories(ctx: Ctx) {
  return all<{ id: string; name: string; parent_name: string | null }>(
    ctx.db,
    `SELECT c.id, c.name, pc.name AS parent_name FROM categories c LEFT JOIN categories pc ON pc.id = c.parent_id, (SELECT ? AS provider_id) l
     WHERE c.kind = 'service' AND c.active = 1 AND ${APPROVED_FOR_CATEGORY} ORDER BY COALESCE(pc.sort, c.sort), pc.id IS NOT NULL, c.sort`,
    ctx.user!.id, ctx.now,
  );
}
