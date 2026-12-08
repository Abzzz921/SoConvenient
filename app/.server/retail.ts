// Retail catalogue, basket and checkout quote. Selling prices are always derived on the server from
// the verified shop price and the confirmed markup rules; order lines snapshot them at checkout.
import { londonParts, londonToMs, parseGbp, parseMinutes, weekdayOfDate } from "~/shared/format";
import { orderTotals, unitPrice, type RetailKind } from "~/shared/pricing";
import { all, auditStmt, bad, like, newId, notFound, one, page, parseJson, run, stmt, type Ctx, requireCap } from "./core";
import { lookupPostcode } from "./providers";
import { getSettings, retailReadiness, type Settings } from "./settings";
import { discardUpload } from "./uploads";

export const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "item";
export type Hours = Record<string, [number, number] | null>;

export interface BranchRow {
  id: string; retailer_id: string; slug: string; name: string; address: string; postcode: string; lat: number | null; lng: number | null; hours: string;
  hours_source: string | null; hours_checked_at: number | null; published: number; checkout_enabled: number; retailer_name: string; kind: RetailKind; retailer_active: number;
}
const BRANCH_SQL = "SELECT b.*, r.name AS retailer_name, r.kind, r.active AS retailer_active FROM branches b JOIN retailers r ON r.id = b.retailer_id";
const PUBLIC_BRANCH = "b.published = 1 AND r.active = 1";
const PUBLIC_PRODUCT = "p.status = 'published' AND p.age_restricted = 0";

export function feeFor(s: Settings, kind: RetailKind) {
  return kind === "grocery" ? s.grocery_fee_pence : s.general_fee_pence;
}
export function minimumFor(s: Settings, kind: RetailKind) {
  return kind === "grocery" ? s.grocery_min_pence : s.general_min_pence;
}

// Public browsing -----------------------------------------------------------------
export async function listStores(ctx: Ctx) {
  const settings = await getSettings(ctx.db);
  const branches = await all<BranchRow & { product_count: number }>(
    ctx.db,
    `SELECT b.*, r.name AS retailer_name, r.kind, r.active AS retailer_active,
      (SELECT COUNT(*) FROM products p WHERE p.branch_id = b.id AND ${PUBLIC_PRODUCT}) AS product_count
     FROM branches b JOIN retailers r ON r.id = b.retailer_id WHERE ${PUBLIC_BRANCH} ORDER BY r.sort, b.name`,
  );
  const open = { grocery: (await retailReadiness(ctx, settings, "grocery")).ok, general: (await retailReadiness(ctx, settings, "general")).ok };
  const coverage = await all<{ outward: string }>(ctx.db, "SELECT outward FROM coverage_areas WHERE active = 1 ORDER BY outward");
  return {
    branches: branches.map((b) => ({ id: b.id, slug: b.slug, name: b.name, retailer: b.retailer_name, kind: b.kind, address: b.address, postcode: b.postcode, hours: parseJson<Hours>(b.hours, {}), product_count: b.product_count, checkoutOpen: open[b.kind] && b.checkout_enabled === 1 })),
    coverage: coverage.map((c) => c.outward), paused: settings.retail_paused, now: ctx.now,
  };
}

export interface ProductCard { id: string; slug: string; name: string; brand: string | null; image_key: string | null; orderable: number; from_cost: number; variant_count: number; unit: string | null; availability: string; category: string | null }

export async function getBranch(ctx: Ctx, slug: string, f: { q?: string | null; category?: string | null; sort?: string | null; page?: number | null }) {
  const branch = await one<BranchRow>(ctx.db, `${BRANCH_SQL} WHERE b.slug = ? AND ${PUBLIC_BRANCH}`, slug);
  if (!branch) return null;
  const settings = await getSettings(ctx.db);
  const where = ["p.branch_id = ?", PUBLIC_PRODUCT];
  const args: (string | number)[] = [branch.id];
  if (f.q) {
    where.push("(p.name LIKE ? ESCAPE '\\' OR p.brand LIKE ? ESCAPE '\\')");
    const t = like(f.q.slice(0, 80));
    args.push(t, t);
  }
  if (f.category) {
    where.push("(c.slug = ? OR pc.slug = ?)");
    args.push(f.category, f.category);
  }
  const pg = page(f, 24);
  const order = f.sort === "price" ? "from_cost ASC" : f.sort === "price-desc" ? "from_cost DESC" : "p.name ASC";
  const base = `FROM products p LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN categories pc ON pc.id = c.parent_id WHERE ${where.join(" AND ")} AND EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.active = 1)`;
  const [rows, total, categories, readiness] = await Promise.all([
    all<ProductCard>(
      ctx.db,
      `SELECT p.id, p.slug, p.name, p.brand, p.image_key, p.orderable, c.name AS category,
        (SELECT MIN(v.cost_pence) FROM variants v WHERE v.product_id = p.id AND v.active = 1) AS from_cost,
        (SELECT COUNT(*) FROM variants v WHERE v.product_id = p.id AND v.active = 1) AS variant_count,
        (SELECT v.unit FROM variants v WHERE v.product_id = p.id AND v.active = 1 ORDER BY v.sort, v.cost_pence LIMIT 1) AS unit,
        (SELECT v.availability FROM variants v WHERE v.product_id = p.id AND v.active = 1 ORDER BY v.sort, v.cost_pence LIMIT 1) AS availability
       ${base} ORDER BY ${order} LIMIT ? OFFSET ?`,
      ...args, pg.limit, pg.offset),
    one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n ${base}`, ...args),
    all<{ slug: string; name: string; n: number }>(
      ctx.db,
      `SELECT COALESCE(pc.slug, c.slug) AS slug, COALESCE(pc.name, c.name) AS name, COUNT(*) AS n FROM products p JOIN categories c ON c.id = p.category_id LEFT JOIN categories pc ON pc.id = c.parent_id
       WHERE p.branch_id = ? AND ${PUBLIC_PRODUCT} AND c.active = 1 AND (pc.id IS NULL OR pc.active = 1) GROUP BY 1, 2 ORDER BY 2`,
      branch.id),
    retailReadiness(ctx, settings, branch.kind),
  ]);
  return {
    branch: publicBranch(branch),
    products: rows.map((r) => ({ ...r, from_price: unitPrice(r.from_cost, branch.kind) })),
    total: total?.n ?? 0, page: pg.page, pageSize: pg.size, categories,
    checkoutOpen: readiness.ok && branch.checkout_enabled === 1, feePence: feeFor(settings, branch.kind), now: ctx.now,
  };
}

function publicBranch(b: BranchRow) {
  return { id: b.id, slug: b.slug, name: b.name, retailer: b.retailer_name, kind: b.kind, address: b.address, postcode: b.postcode, hours: parseJson<Hours>(b.hours, {}), hours_checked_at: b.hours_checked_at };
}

export async function getProduct(ctx: Ctx, branchSlug: string, productSlug: string) {
  const branch = await one<BranchRow>(ctx.db, `${BRANCH_SQL} WHERE b.slug = ? AND ${PUBLIC_BRANCH}`, branchSlug);
  if (!branch) return null;
  const product = await one<{ id: string; slug: string; name: string; brand: string | null; description: string | null; image_key: string | null; source: string | null; checked_at: number | null; orderable: number; category: string | null }>(
    ctx.db, `SELECT p.id, p.slug, p.name, p.brand, p.description, p.image_key, p.source, p.checked_at, p.orderable, c.name AS category FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.branch_id = ? AND p.slug = ? AND ${PUBLIC_PRODUCT}`, branch.id, productSlug);
  if (!product) return null;
  const settings = await getSettings(ctx.db);
  const variants = await all<{ id: string; label: string; unit: string | null; cost_pence: number; availability: string }>(ctx.db, "SELECT id, label, unit, cost_pence, availability FROM variants WHERE product_id = ? AND active = 1 ORDER BY sort, cost_pence", product.id);
  const readiness = await retailReadiness(ctx, settings, branch.kind);
  return {
    branch: publicBranch(branch), product,
    variants: variants.map((v) => ({ id: v.id, label: v.label, unit: v.unit, availability: v.availability, price_pence: unitPrice(v.cost_pence, branch.kind) })),
    checkoutOpen: readiness.ok && branch.checkout_enabled === 1,
  };
}

export async function searchProducts(ctx: Ctx, q: string) {
  const t = like(q.slice(0, 80));
  const rows = await all<{ slug: string; name: string; brand: string | null; image_key: string | null; branch_slug: string; branch_name: string; kind: RetailKind; from_cost: number; variant_count: number }>(
    ctx.db,
    `SELECT p.slug, p.name, p.brand, p.image_key, b.slug AS branch_slug, b.name AS branch_name, r.kind,
      (SELECT MIN(v.cost_pence) FROM variants v WHERE v.product_id = p.id AND v.active = 1) AS from_cost,
      (SELECT COUNT(*) FROM variants v WHERE v.product_id = p.id AND v.active = 1) AS variant_count
     FROM products p JOIN branches b ON b.id = p.branch_id JOIN retailers r ON r.id = b.retailer_id
     WHERE ${PUBLIC_PRODUCT} AND ${PUBLIC_BRANCH} AND (p.name LIKE ? ESCAPE '\\' OR p.brand LIKE ? ESCAPE '\\')
     AND EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.active = 1) ORDER BY p.name LIMIT 24`,
    t, t);
  return rows.map((r) => ({ ...r, from_price: unitPrice(r.from_cost, r.kind) }));
}

// Basket ---------------------------------------------------------------------------
interface CartLine {
  variant_id: string; qty: number; label: string; unit: string | null; cost_pence: number; availability: string; product_id: string; product_slug: string; name: string; brand: string | null; image_key: string | null;
  branch_id: string; branch_slug: string; branch_name: string; kind: RetailKind; checkout_enabled: number; purchasable: number;
}
const CART_SQL = `SELECT ci.variant_id, ci.qty, v.label, v.unit, v.cost_pence, v.availability, p.id AS product_id, p.slug AS product_slug, p.name, p.brand, p.image_key,
  b.id AS branch_id, b.slug AS branch_slug, b.name AS branch_name, r.kind, b.checkout_enabled,
  (v.active = 1 AND p.status = 'published' AND p.orderable = 1 AND p.age_restricted = 0 AND b.published = 1 AND r.active = 1 AND v.availability != 'out_of_stock') AS purchasable
  FROM cart_items ci JOIN variants v ON v.id = ci.variant_id JOIN products p ON p.id = v.product_id JOIN branches b ON b.id = p.branch_id JOIN retailers r ON r.id = b.retailer_id
  WHERE ci.user_id = ?`;

export async function setCartItem(ctx: Ctx, input: { variant_id: string; qty: number; add?: boolean }) {
  const user = ctx.user!;
  if (input.qty <= 0 && !input.add) {
    await run(ctx.db, "DELETE FROM cart_items WHERE user_id = ? AND variant_id = ?", user.id, input.variant_id);
    return {};
  }
  const v = await one(
    ctx.db,
    `SELECT 1 FROM variants v JOIN products p ON p.id = v.product_id JOIN branches b ON b.id = p.branch_id JOIN retailers r ON r.id = b.retailer_id
     WHERE v.id = ? AND v.active = 1 AND p.orderable = 1 AND v.availability != 'out_of_stock' AND ${PUBLIC_PRODUCT} AND ${PUBLIC_BRANCH}`,
    input.variant_id);
  if (!v) throw bad("This item can't be ordered at the moment.");
  const qty = Math.max(1, Math.min(99, input.qty));
  await run(
    ctx.db,
    `INSERT INTO cart_items (user_id, variant_id, qty, updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id, variant_id) DO UPDATE SET qty = ${input.add ? "MIN(99, qty + excluded.qty)" : "excluded.qty"}, updated_at = excluded.updated_at`,
    user.id, input.variant_id, qty, ctx.now);
  return {};
}

export async function cartCount(ctx: Ctx): Promise<number> {
  if (!ctx.user) return 0;
  return (await one<{ n: number }>(ctx.db, "SELECT COALESCE(SUM(qty), 0) AS n FROM cart_items WHERE user_id = ?", ctx.user.id))?.n ?? 0;
}

function priceLines(lines: CartLine[]) {
  return lines.map((l) => ({ ...l, unit_price_pence: unitPrice(l.cost_pence, l.kind), line_pence: unitPrice(l.cost_pence, l.kind) * l.qty, purchasable: l.purchasable === 1 }));
}

/** Baskets are kept per branch: one branch per checkout. */
export async function getCart(ctx: Ctx) {
  const lines = priceLines(await all<CartLine>(ctx.db, `${CART_SQL} ORDER BY b.name, p.name`, ctx.user!.id));
  const settings = await getSettings(ctx.db);
  const groups = new Map<string, typeof lines>();
  for (const l of lines) groups.set(l.branch_id, [...(groups.get(l.branch_id) ?? []), l]);
  const baskets = [];
  for (const [branchId, items] of groups) {
    const kind = items[0].kind;
    const fee = feeFor(settings, kind);
    const itemsPence = items.filter((i) => i.purchasable).reduce((s, i) => s + i.line_pence, 0);
    const readiness = await retailReadiness(ctx, settings, kind);
    baskets.push({
      branch_id: branchId, branch_slug: items[0].branch_slug, branch_name: items[0].branch_name, kind, items, itemsPence, feePence: fee,
      totalPence: fee == null ? null : itemsPence + fee, minimumPence: minimumFor(settings, kind),
      checkoutOpen: readiness.ok && items[0].checkout_enabled === 1,
    });
  }
  return { baskets };
}

// Checkout quote ---------------------------------------------------------------------
export interface SlotOption { slot_id: string; date: string; start_min: number; end_min: number; remaining: number }

/** Bookable delivery windows over the next 7 days: active, in the future, within capacity and with the branch open. */
export async function availableSlots(ctx: Ctx, branch: { hours: string }): Promise<SlotOption[]> {
  const slots = await all<{ id: string; weekday: number; start_min: number; end_min: number; capacity: number }>(ctx.db, "SELECT id, weekday, start_min, end_min, capacity FROM delivery_slots WHERE active = 1 AND capacity > 0 ORDER BY start_min");
  if (!slots.length) return [];
  const hours = parseJson<Hours>(branch.hours, {});
  const today = londonParts(ctx.now).date;
  const [y, m, d] = today.split("-").map(Number);
  const dates = Array.from({ length: 8 }, (_, i) => new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10));
  const booked = await all<{ slot_date: string; slot_id: string; n: number }>(
    ctx.db, `SELECT slot_date, slot_id, COUNT(*) AS n FROM orders WHERE status != 'cancelled' AND slot_date IN (${dates.map(() => "?").join(",")}) GROUP BY slot_date, slot_id`, ...dates);
  const used = new Map(booked.map((b) => [`${b.slot_date}|${b.slot_id}`, b.n]));
  const out: SlotOption[] = [];
  for (const date of dates) {
    const wd = weekdayOfDate(date);
    const open = hours[String(wd)];
    if (!open) continue; // closed, or hours not recorded for that day: never assumed
    for (const s of slots) {
      if (s.weekday !== wd) continue;
      const startMs = londonToMs(date, s.start_min)!;
      if (startMs < ctx.now + 90 * 60_000) continue; // shopping needs lead time before the window opens
      if (open[0] >= s.end_min || open[1] <= Math.max(open[0], s.start_min - 180)) continue; // store must be open shortly before or during the window
      const remaining = s.capacity - (used.get(`${date}|${s.id}`) ?? 0);
      if (remaining > 0) out.push({ slot_id: s.id, date, start_min: s.start_min, end_min: s.end_min, remaining });
    }
  }
  return out;
}

export async function isCovered(ctx: Ctx, outward: string): Promise<boolean> {
  return Boolean(await one(ctx.db, "SELECT 1 FROM coverage_areas WHERE outward = ? AND active = 1", outward));
}

export async function checkoutQuote(ctx: Ctx, branchId: string) {
  const user = ctx.user!;
  const branch = await one<BranchRow>(ctx.db, `${BRANCH_SQL} WHERE b.id = ? AND ${PUBLIC_BRANCH}`, branchId);
  if (!branch) throw notFound();
  const settings = await getSettings(ctx.db);
  const lines = priceLines(await all<CartLine>(ctx.db, `${CART_SQL} AND b.id = ? ORDER BY p.name`, user.id, branchId));
  const buyable = lines.filter((l) => l.purchasable);
  const fee = feeFor(settings, branch.kind);
  const readiness = await retailReadiness(ctx, settings, branch.kind);
  const blockers = [...readiness.blockers];
  if (branch.checkout_enabled !== 1) blockers.push("Ordering from this branch is not open.");
  const totals = fee == null ? null : orderTotals(buyable.map((l) => ({ unitPricePence: l.unit_price_pence, qty: l.qty })), fee);
  const minimum = minimumFor(settings, branch.kind);
  const [addresses, slots, coverage] = await Promise.all([
    all<{ id: string; label: string | null; line1: string; city: string; postcode: string; outward: string; covered: number }>(
      ctx.db, "SELECT a.id, a.label, a.line1, a.city, a.postcode, a.outward, EXISTS (SELECT 1 FROM coverage_areas c WHERE c.outward = a.outward AND c.active = 1) AS covered FROM addresses a WHERE a.user_id = ? AND a.deleted_at IS NULL ORDER BY a.created_at DESC", user.id),
    availableSlots(ctx, branch),
    all<{ outward: string }>(ctx.db, "SELECT outward FROM coverage_areas WHERE active = 1 ORDER BY outward"),
  ]);
  return {
    branch: publicBranch(branch), lines, itemsPence: totals?.itemsPence ?? buyable.reduce((s, l) => s + l.line_pence, 0), feePence: fee, totalPence: totals?.totalPence ?? null,
    minimumPence: minimum, belowMinimum: minimum != null && (totals?.itemsPence ?? 0) < minimum,
    open: blockers.length === 0, blockers: can(ctx) ? blockers : [], addresses, slots, coverage: coverage.map((c) => c.outward),
  };
}
// Staff see the precise configuration blockers; customers see a plain "not open yet" state.
const can = (ctx: Ctx) => Boolean(ctx.user?.roles.length);

// Admin: retailers, branches, coverage, windows -----------------------------------------
export async function saveRetailer(ctx: Ctx, input: { id: string | null; name: string; kind: RetailKind; description: string | null; active: boolean }) {
  if (input.id) {
    const changed = await run(ctx.db, "UPDATE retailers SET name = ?, kind = ?, description = ?, active = ? WHERE id = ?", input.name, input.kind, input.description, input.active ? 1 : 0, input.id);
    if (!changed) throw notFound();
    await auditStmt(ctx, "retailer.update", "retailer", input.id, null, { active: input.active, kind: input.kind }).run();
    return { id: input.id };
  }
  const id = slugify(input.name);
  if (await one(ctx.db, "SELECT 1 FROM retailers WHERE id = ? OR slug = ?", id, id)) throw bad("A retailer with that name already exists.", { name: "Already exists." });
  await ctx.db.batch([
    stmt(ctx.db, "INSERT INTO retailers (id, slug, name, kind, description, active, sort) VALUES (?,?,?,?,?,?,(SELECT COALESCE(MAX(sort), 0) + 10 FROM retailers))", id, id, input.name, input.kind, input.description, input.active ? 1 : 0),
    auditStmt(ctx, "retailer.create", "retailer", id),
  ]);
  return { id };
}

export function parseHours(input: Record<string, { open?: string; close?: string; closed?: boolean } | undefined>): Hours {
  const out: Hours = {};
  for (let d = 0; d < 7; d++) {
    const v = input[String(d)];
    if (!v) continue;
    if (v.closed) {
      out[d] = null;
      continue;
    }
    if (!v.open && !v.close) continue; // not recorded
    const o = parseMinutes(v.open ?? "");
    const c = parseMinutes(v.close ?? "");
    if (o == null || c == null || c <= o) throw bad("Opening hours need an opening time before the closing time (use 24:00 for midnight).");
    out[d] = [o, c];
  }
  return out;
}

export interface BranchInput {
  id: string | null; retailer_id: string; name: string; address: string; postcode: string; hours: Hours; hours_source: string | null; published: boolean; checkout_enabled: boolean;
}

export async function saveBranch(ctx: Ctx, input: BranchInput) {
  const retailer = await one<{ id: string; active: number }>(ctx.db, "SELECT id, active FROM retailers WHERE id = ?", input.retailer_id);
  if (!retailer) throw bad("Choose a retailer.", { retailer_id: "Required." });
  const geo = await lookupPostcode(ctx, input.postcode);
  const recorded = Object.keys(input.hours).length;
  if ((input.published || input.checkout_enabled) && (!recorded || !input.hours_source)) throw bad("Record the branch's opening hours and where you verified them before publishing.", { hours_source: "Required to publish." });
  if (input.checkout_enabled && !input.published) throw bad("Publish the branch before opening it for orders.");
  const hours = JSON.stringify(input.hours);
  if (input.id) {
    const changed = await run(ctx.db, "UPDATE branches SET retailer_id=?, name=?, address=?, postcode=?, lat=?, lng=?, hours_checked_at = CASE WHEN hours = ? AND hours_source IS ? THEN hours_checked_at ELSE ? END, hours=?, hours_source=?, published=?, checkout_enabled=?, updated_at=? WHERE id=?",
      input.retailer_id, input.name, input.address, geo.postcode, geo.lat, geo.lng, hours, input.hours_source, recorded ? ctx.now : null, hours, input.hours_source, input.published ? 1 : 0, input.checkout_enabled ? 1 : 0, ctx.now, input.id);
    if (!changed) throw notFound();
    await auditStmt(ctx, "branch.update", "branch", input.id, null, { published: input.published, checkout_enabled: input.checkout_enabled }).run();
    return { id: input.id };
  }
  const id = newId("brn");
  let slug = slugify(input.name);
  if (await one(ctx.db, "SELECT 1 FROM branches WHERE slug = ?", slug)) slug = `${slug}-${id.slice(-5)}`;
  await ctx.db.batch([
    stmt(ctx.db, "INSERT INTO branches (id, retailer_id, slug, name, address, postcode, lat, lng, hours, hours_source, hours_checked_at, published, checkout_enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      id, input.retailer_id, slug, input.name, input.address, geo.postcode, geo.lat, geo.lng, hours, input.hours_source, recorded ? ctx.now : null, input.published ? 1 : 0, input.checkout_enabled ? 1 : 0, ctx.now, ctx.now),
    auditStmt(ctx, "branch.create", "branch", id),
  ]);
  return { id };
}

export async function saveCoverage(ctx: Ctx, input: { outwards: string; note: string | null; remove: boolean }) {
  const codes = [...new Set(input.outwards.toUpperCase().split(/[\s,;]+/).filter(Boolean))];
  if (!codes.length) throw bad("Enter at least one outward code, e.g. RM9.", { outwards: "Required." });
  for (const c of codes) if (!/^[A-Z]{1,2}\d[A-Z\d]?$/.test(c)) throw bad(`"${c}" isn't a postcode outward code (e.g. RM9, IG11).`, { outwards: "Use outward codes such as RM9." });
  if (codes.length > 100) throw bad("Add at most 100 codes at a time.");
  await ctx.db.batch([
    ...codes.map((c) => input.remove
      ? stmt(ctx.db, "UPDATE coverage_areas SET active = 0 WHERE outward = ?", c)
      : stmt(ctx.db, "INSERT INTO coverage_areas (outward, note, active, created_at) VALUES (?,?,1,?) ON CONFLICT(outward) DO UPDATE SET active = 1, note = COALESCE(excluded.note, note)", c, input.note, ctx.now)),
    auditStmt(ctx, input.remove ? "coverage.remove" : "coverage.add", "coverage", null, null, { codes }),
  ]);
  return {};
}

/**
 * Create one delivery window per chosen day, or edit one window. Every submitted field is stored:
 * - creating: `active` applies to the new windows (active when not sent);
 * - editing: a single entry in `weekdays` moves the window to that day (unchanged when none is sent), and
 *   `active` follows the tick box, where "not sent" means unticked.
 * Orders already placed keep the date and times they were booked with.
 */
export async function saveSlot(ctx: Ctx, input: { id: string | null; weekdays: number[]; start: string; end: string; capacity: number; active?: boolean }) {
  const s = parseMinutes(input.start);
  const e = parseMinutes(input.end);
  if (s == null || e == null || e <= s) throw bad("The window needs a start time before its end time.", { start: "Check the times." });
  if (input.capacity < 0 || input.capacity > 500) throw bad("Capacity must be between 0 and 500.", { capacity: "0–500." });
  const weekdays = [...new Set(input.weekdays)];
  if (input.id) {
    if (weekdays.length > 1) throw bad("A delivery window belongs to one day. Choose a single day here, or add new windows for the other days.", { weekdays: "Choose one day." });
    const active = input.active ? 1 : 0;
    const changed = await run(ctx.db, "UPDATE delivery_slots SET weekday = COALESCE(?, weekday), start_min = ?, end_min = ?, capacity = ?, active = ? WHERE id = ?", weekdays[0] ?? null, s, e, input.capacity, active, input.id);
    if (!changed) throw notFound();
    await auditStmt(ctx, "slot.save", "slot", input.id, null, { weekday: weekdays[0] ?? null, start: s, end: e, capacity: input.capacity, active: active === 1 }).run();
    return { ids: [input.id] };
  }
  if (!weekdays.length) throw bad("Choose at least one day.", { weekdays: "Choose days." });
  const active = input.active === false ? 0 : 1;
  const ids = weekdays.map(() => newId("slt"));
  await ctx.db.batch([
    ...weekdays.map((wd, i) => stmt(ctx.db, "INSERT INTO delivery_slots (id, weekday, start_min, end_min, capacity, active) VALUES (?,?,?,?,?,?)", ids[i], wd, s, e, input.capacity, active)),
    auditStmt(ctx, "slot.save", "slot", null, null, { ids, weekdays, start: s, end: e, capacity: input.capacity, active: active === 1 }),
  ]);
  return { ids };
}

// Admin: products ----------------------------------------------------------------------
export interface VariantInput { id: string | null; label: string; unit: string | null; cost_pence: number; availability: "unknown" | "in_stock" | "out_of_stock"; active: boolean }
export interface ProductInput {
  id: string | null; branch_id: string; category_id: string | null; name: string; brand: string | null; description: string | null; image_key: string | null;
  source: string | null; checked_on: string | null; age_restricted: boolean; orderable: boolean; publish: boolean; variants: VariantInput[];
}

function parseChecked(ctx: Ctx, date: string | null): number | null {
  if (!date) return null;
  const ms = Date.parse(`${date}T12:00:00Z`);
  if (Number.isNaN(ms) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw bad("Enter the date the price was checked.", { checked_on: "Invalid date." });
  if (ms > ctx.now + 86_400_000) throw bad("The checked date can't be in the future.", { checked_on: "In the future." });
  return ms;
}

/** A product may be shown to customers only with a verified price source and date, and never if age-restricted. */
function assertPublishable(p: { source: string | null; checked_at: number | null; age_restricted: boolean; activeVariants: number }) {
  if (p.age_restricted) throw bad("Age-restricted products can't be published until age-verification controls are in place.");
  if (!p.source || !p.checked_at) throw bad("Record where and when the price was verified before publishing.", { source: "Required to publish." });
  if (!p.activeVariants) throw bad("Add at least one active variant with a price before publishing.");
}

export async function saveProduct(ctx: Ctx, input: ProductInput) {
  const branch = await one(ctx.db, "SELECT 1 FROM branches WHERE id = ?", input.branch_id);
  if (!branch) throw bad("Choose a branch.");
  if (input.category_id && !(await one(ctx.db, "SELECT 1 FROM categories WHERE id = ? AND kind = 'retail'", input.category_id))) throw bad("Choose a retail category.", { category_id: "Invalid category." });
  if (!input.variants.length) throw bad("Add at least one variant with a price.");
  const labels = input.variants.map((v) => v.label.toLowerCase());
  if (new Set(labels).size !== labels.length) throw bad("Each variant needs a different label.");
  const checked = parseChecked(ctx, input.checked_on);
  const existing = input.id ? await one<{ status: string; slug: string; image_key: string | null }>(ctx.db, "SELECT status, slug, image_key FROM products WHERE id = ? AND branch_id = ?", input.id, input.branch_id) : null;
  if (input.id && !existing) throw notFound();
  const status = input.publish ? "published" : existing?.status === "archived" ? "archived" : "draft";
  if (input.publish) assertPublishable({ source: input.source, checked_at: checked, age_restricted: input.age_restricted, activeVariants: input.variants.filter((v) => v.active).length });
  const id = input.id ?? newId("prd");
  let slug = existing?.slug ?? slugify([input.brand, input.name].filter(Boolean).join(" "));
  if (!existing && (await one(ctx.db, "SELECT 1 FROM products WHERE branch_id = ? AND slug = ?", input.branch_id, slug))) slug = `${slug}-${id.slice(-5)}`;
  if (input.image_key) {
    const ok = await run(ctx.db, "UPDATE uploads SET entity_type = 'product', entity_id = ? WHERE key = ? AND purpose = 'product'", id, input.image_key);
    if (!ok) throw bad("Upload the image again.");
  }
  const previousImage = existing?.image_key ?? null;
  const stmts = [
    existing
      ? stmt(ctx.db, "UPDATE products SET category_id=?, name=?, brand=?, description=?, image_key=COALESCE(?, image_key), source=?, checked_at=?, age_restricted=?, orderable=?, status=?, updated_at=? WHERE id=?",
          input.category_id, input.name, input.brand, input.description, input.image_key, input.source, checked, input.age_restricted ? 1 : 0, input.orderable ? 1 : 0, status, ctx.now, id)
      : stmt(ctx.db, "INSERT INTO products (id, branch_id, category_id, slug, name, brand, description, image_key, source, checked_at, age_restricted, orderable, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          id, input.branch_id, input.category_id, slug, input.name, input.brand, input.description, input.image_key, input.source, checked, input.age_restricted ? 1 : 0, input.orderable ? 1 : 0, status, ctx.now, ctx.now),
    // Variants are never deleted (orders reference them): ones missing from the form are deactivated.
    ...(existing ? [stmt(ctx.db, `UPDATE variants SET active = 0 WHERE product_id = ? AND id NOT IN (${input.variants.map(() => "?").join(",") || "''"})`, id, ...input.variants.map((v) => v.id ?? ""))] : []),
    ...input.variants.map((v, i) => v.id
      ? stmt(ctx.db, "UPDATE variants SET label = ?, unit = ?, cost_pence = ?, availability = ?, active = ?, sort = ? WHERE id = ? AND product_id = ?", v.label, v.unit, v.cost_pence, v.availability, v.active ? 1 : 0, i, v.id, id)
      : stmt(ctx.db, "INSERT INTO variants (id, product_id, label, unit, cost_pence, availability, active, sort) VALUES (?,?,?,?,?,?,?,?)", newId("var"), id, v.label, v.unit, v.cost_pence, v.availability, v.active ? 1 : 0, i)),
    auditStmt(ctx, existing ? "product.update" : "product.create", "product", id, null, { status }),
  ];
  try {
    await ctx.db.batch(stmts);
  } catch (e) {
    if (String(e).includes("UNIQUE")) throw bad("Each variant needs a different label.");
    throw e;
  }
  if (input.image_key && previousImage && previousImage !== input.image_key) await releaseProductImage(ctx, previousImage);
  return { id };
}

/** Delete a catalogue image's file once no product shows it. Order lines that snapshotted it keep it. */
async function releaseProductImage(ctx: Ctx, key: string) {
  if (await one(ctx.db, "SELECT 1 FROM products WHERE image_key = ? UNION ALL SELECT 1 FROM order_items WHERE image_key = ? LIMIT 1", key, key)) return;
  await discardUpload(ctx, key);
}

/** Take the image off a product, e.g. when it turns out it can't lawfully be used. The product is otherwise unchanged. */
export async function removeProductImage(ctx: Ctx, input: { id: string }) {
  const p = await one<{ image_key: string | null }>(ctx.db, "SELECT image_key FROM products WHERE id = ?", input.id);
  if (!p) throw notFound();
  if (!p.image_key) return { removed: false };
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE products SET image_key = NULL, updated_at = ? WHERE id = ? AND image_key = ?", ctx.now, input.id, p.image_key),
    auditStmt(ctx, "product.image_remove", "product", input.id),
  ]);
  await releaseProductImage(ctx, p.image_key);
  return { removed: true };
}

export async function setProductStatus(ctx: Ctx, input: { id: string; status: "draft" | "published" | "archived" }) {
  const p = await one<{ source: string | null; checked_at: number | null; age_restricted: number; n: number }>(ctx.db, "SELECT source, checked_at, age_restricted, (SELECT COUNT(*) FROM variants v WHERE v.product_id = products.id AND v.active = 1) AS n FROM products WHERE id = ?", input.id);
  if (!p) throw notFound();
  if (input.status === "published") assertPublishable({ source: p.source, checked_at: p.checked_at, age_restricted: p.age_restricted === 1, activeVariants: p.n });
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE products SET status = ?, updated_at = ? WHERE id = ?", input.status, ctx.now, input.id),
    auditStmt(ctx, "product.status", "product", input.id, null, { status: input.status }),
  ]);
  return {};
}

// CSV import / export ----------------------------------------------------------------------
export const CSV_COLUMNS = ["name", "brand", "category", "description", "variant", "unit", "price", "availability", "source", "checked", "orderable", "age_restricted"] as const;

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows;
}
// Prefix formula-like cells so exported files are safe to open in spreadsheet software.
const csvCell = (v: unknown) => {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

interface ImportRow { line: number; name: string; brand: string | null; category_id: string | null; description: string | null; variant: string; unit: string | null; cost_pence: number; availability: string; source: string; checked_at: number; orderable: boolean; age_restricted: boolean }

export async function importProducts(ctx: Ctx, input: { branch_id: string; csv: string; commit: boolean }) {
  const branch = await one<{ id: string }>(ctx.db, "SELECT id FROM branches WHERE id = ?", input.branch_id);
  if (!branch) throw bad("Choose a branch.");
  if (input.csv.length > 600_000) throw bad("The file is too large. Import at most about 2,000 rows at a time.");
  const rows = parseCsv(input.csv);
  if (rows.length < 2) throw bad("The file needs a header row and at least one product row.");
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const missing = ["name", "price", "source", "checked"].filter((c) => !header.includes(c));
  if (missing.length) throw bad(`Missing required column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. Expected columns: ${CSV_COLUMNS.join(", ")}.`);
  if (rows.length > 2001) throw bad("Import at most 2,000 rows at a time.");
  const cats = new Map((await all<{ id: string; slug: string; name: string }>(ctx.db, "SELECT id, slug, name FROM categories WHERE kind = 'retail'")).flatMap((c) => [[c.slug, c.id], [c.name.toLowerCase(), c.id]]));
  const errors: { line: number; message: string }[] = [];
  const valid: ImportRow[] = [];
  const seen = new Set<string>();
  const truthy = (s: string, dflt: boolean) => (s === "" ? dflt : ["1", "yes", "true", "y"].includes(s.toLowerCase()));
  rows.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const get = (c: string) => (cells[header.indexOf(c)] ?? "").trim();
    const fail = (message: string) => void errors.push({ line, message });
    const name = get("name");
    if (!name || name.length > 120) return fail("Name is required (up to 120 characters).");
    const cost = parseGbp(get("price"));
    if (cost == null || cost <= 0) return fail(`Price "${get("price")}" isn't a valid amount in pounds (e.g. 1.25).`);
    const source = get("source");
    if (!source) return fail("Source is required: where was this price verified?");
    const checkedRaw = get("checked");
    const checked = /^\d{4}-\d{2}-\d{2}$/.test(checkedRaw) ? Date.parse(`${checkedRaw}T12:00:00Z`) : NaN;
    if (Number.isNaN(checked)) return fail("Checked date must be YYYY-MM-DD.");
    if (checked > ctx.now + 86_400_000) return fail("Checked date is in the future.");
    const catRaw = get("category").toLowerCase();
    if (catRaw && !cats.has(catRaw)) return fail(`Unknown category "${get("category")}".`);
    const availability = get("availability").toLowerCase().replace(/\s+/g, "_") || "unknown";
    if (!["unknown", "in_stock", "out_of_stock"].includes(availability)) return fail("Availability must be unknown, in_stock or out_of_stock.");
    const variant = get("variant").slice(0, 60);
    const brand = get("brand").slice(0, 80) || null;
    const key = `${slugify([brand, name].filter(Boolean).join(" "))}|${variant.toLowerCase()}`;
    if (seen.has(key)) return fail("Duplicate product and variant in this file.");
    seen.add(key);
    valid.push({ line, name, brand, category_id: catRaw ? cats.get(catRaw)! : null, description: get("description").slice(0, 2000) || null, variant, unit: get("unit").slice(0, 40) || null, cost_pence: cost, availability, source: source.slice(0, 200), checked_at: checked, orderable: truthy(get("orderable"), true), age_restricted: truthy(get("age_restricted"), false) });
  });
  const groups = new Map<string, ImportRow[]>();
  for (const r of valid) {
    const slug = slugify([r.brand, r.name].filter(Boolean).join(" "));
    groups.set(slug, [...(groups.get(slug) ?? []), r]);
  }
  const summary = { rows: rows.length - 1, validRows: valid.length, products: groups.size, errors: errors.slice(0, 200), errorCount: errors.length, committed: false, created: 0, updated: 0 };
  if (!input.commit || !valid.length) return summary;
  // Imported products are saved as drafts (existing ones keep their status); staff publish after review.
  const existing = new Map((await all<{ id: string; slug: string }>(ctx.db, "SELECT id, slug FROM products WHERE branch_id = ?", branch.id)).map((p) => [p.slug, p.id]));
  const stmts = [];
  for (const [slug, items] of groups) {
    const first = items[0];
    let id = existing.get(slug);
    if (id) {
      summary.updated++;
      stmts.push(stmt(ctx.db, "UPDATE products SET name=?, brand=?, category_id=COALESCE(?, category_id), description=COALESCE(?, description), source=?, checked_at=?, orderable=?, age_restricted=?, status = CASE WHEN ? = 1 AND status = 'published' THEN 'draft' ELSE status END, updated_at=? WHERE id=?",
        first.name, first.brand, first.category_id, first.description, first.source, first.checked_at, first.orderable ? 1 : 0, first.age_restricted ? 1 : 0, first.age_restricted ? 1 : 0, ctx.now, id));
    } else {
      summary.created++;
      id = newId("prd");
      stmts.push(stmt(ctx.db, "INSERT INTO products (id, branch_id, category_id, slug, name, brand, description, source, checked_at, age_restricted, orderable, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,'draft',?,?)",
        id, branch.id, first.category_id, slug, first.name, first.brand, first.description, first.source, first.checked_at, first.age_restricted ? 1 : 0, first.orderable ? 1 : 0, ctx.now, ctx.now));
    }
    for (const r of items) {
      stmts.push(stmt(ctx.db, "INSERT INTO variants (id, product_id, label, unit, cost_pence, availability) VALUES (?,?,?,?,?,?) ON CONFLICT(product_id, label) DO UPDATE SET unit = excluded.unit, cost_pence = excluded.cost_pence, availability = excluded.availability, active = 1",
        newId("var"), id, r.variant, r.unit, r.cost_pence, r.availability));
    }
  }
  stmts.push(auditStmt(ctx, "product.import", "branch", branch.id, null, { created: summary.created, updated: summary.updated, rejected: errors.length }));
  for (let i = 0; i < stmts.length; i += 80) await ctx.db.batch(stmts.slice(i, i + 80));
  summary.committed = true;
  return summary;
}

export async function exportProducts(ctx: Ctx, branchId: string): Promise<string> {
  requireCap(ctx, "catalogue");
  const rows = await all<{ name: string; brand: string | null; category: string | null; description: string | null; label: string; unit: string | null; cost_pence: number; availability: string; source: string | null; checked_at: number | null; orderable: number; age_restricted: number }>(
    ctx.db,
    `SELECT p.name, p.brand, c.slug AS category, p.description, v.label, v.unit, v.cost_pence, v.availability, p.source, p.checked_at, p.orderable, p.age_restricted
     FROM products p JOIN variants v ON v.product_id = p.id LEFT JOIN categories c ON c.id = p.category_id WHERE p.branch_id = ? AND p.status != 'archived' AND v.active = 1 ORDER BY p.name, v.sort LIMIT 10000`,
    branchId);
  return toCsv([
    [...CSV_COLUMNS],
    ...rows.map((r) => [r.name, r.brand, r.category, r.description, r.label, r.unit, (r.cost_pence / 100).toFixed(2), r.availability, r.source, r.checked_at ? new Date(r.checked_at).toISOString().slice(0, 10) : "", r.orderable ? "yes" : "no", r.age_restricted ? "yes" : "no"]),
  ]);
}

// Admin reads --------------------------------------------------------------------------
export async function adminCatalogue(ctx: Ctx) {
  requireCap(ctx, "catalogue");
  const settings = await getSettings(ctx.db);
  const [retailers, branches, coverage, slots] = await Promise.all([
    all<{ id: string; name: string; kind: RetailKind; description: string | null; active: number; branches: number }>(ctx.db, "SELECT r.*, (SELECT COUNT(*) FROM branches b WHERE b.retailer_id = r.id) AS branches FROM retailers r ORDER BY r.sort, r.name"),
    all<BranchRow & { products: number; published_products: number }>(ctx.db, `SELECT b.*, r.name AS retailer_name, r.kind, r.active AS retailer_active, (SELECT COUNT(*) FROM products p WHERE p.branch_id = b.id AND p.status != 'archived') AS products, (SELECT COUNT(*) FROM products p WHERE p.branch_id = b.id AND p.status = 'published') AS published_products FROM branches b JOIN retailers r ON r.id = b.retailer_id ORDER BY r.sort, b.name`),
    all<{ outward: string; note: string | null; active: number }>(ctx.db, "SELECT outward, note, active FROM coverage_areas ORDER BY active DESC, outward"),
    all<{ id: string; weekday: number; start_min: number; end_min: number; capacity: number; active: number }>(ctx.db, "SELECT * FROM delivery_slots ORDER BY weekday, start_min"),
  ]);
  return {
    retailers, branches: branches.map((b) => ({ ...b, hours: parseJson<Hours>(b.hours, {}) })), coverage, slots,
    readiness: { grocery: await retailReadiness(ctx, settings, "grocery"), general: await retailReadiness(ctx, settings, "general") },
  };
}

export async function adminBranchProducts(ctx: Ctx, branchId: string, f: { q?: string | null; status?: string | null; page?: number | null }) {
  requireCap(ctx, "catalogue");
  const branch = await one<BranchRow>(ctx.db, `${BRANCH_SQL} WHERE b.id = ?`, branchId);
  if (!branch) throw notFound();
  const where = ["p.branch_id = ?"];
  const args: (string | number)[] = [branchId];
  if (f.q) {
    where.push("(p.name LIKE ? ESCAPE '\\' OR p.brand LIKE ? ESCAPE '\\')");
    args.push(like(f.q.slice(0, 80)), like(f.q.slice(0, 80)));
  }
  if (f.status && ["draft", "published", "archived"].includes(f.status)) {
    where.push("p.status = ?");
    args.push(f.status);
  } else where.push("p.status != 'archived'");
  const pg = page(f, 30);
  const items = await all<{ id: string; name: string; brand: string | null; status: string; orderable: number; age_restricted: number; image_key: string | null; source: string | null; checked_at: number | null; category: string | null; variants: number; from_cost: number | null }>(
    ctx.db,
    `SELECT p.id, p.name, p.brand, p.status, p.orderable, p.age_restricted, p.image_key, p.source, p.checked_at, c.name AS category,
      (SELECT COUNT(*) FROM variants v WHERE v.product_id = p.id AND v.active = 1) AS variants, (SELECT MIN(v.cost_pence) FROM variants v WHERE v.product_id = p.id AND v.active = 1) AS from_cost
     FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE ${where.join(" AND ")} ORDER BY p.updated_at DESC LIMIT ? OFFSET ?`,
    ...args, pg.limit + 1, pg.offset);
  return { branch: { ...branch, hours: parseJson<Hours>(branch.hours, {}) }, items: items.slice(0, pg.limit).map((i) => ({ ...i, from_price: i.from_cost == null ? null : unitPrice(i.from_cost, branch.kind) })), page: pg.page, hasMore: items.length > pg.limit };
}

export async function adminProduct(ctx: Ctx, id: string) {
  requireCap(ctx, "catalogue");
  const product = await one<Record<string, unknown> & { id: string; branch_id: string }>(ctx.db, "SELECT * FROM products WHERE id = ?", id);
  if (!product) throw notFound();
  const variants = await all<{ id: string; label: string; unit: string | null; cost_pence: number; availability: string; active: number }>(ctx.db, "SELECT id, label, unit, cost_pence, availability, active FROM variants WHERE product_id = ? ORDER BY sort", id);
  return { product, variants };
}

