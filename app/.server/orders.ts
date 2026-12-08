// Retail orders: checkout, shopper/driver fulfilment, customer-approved substitutions and reconciliation.
// Nothing is charged above what the customer has explicitly approved and paid; anything not bought is refunded.
import { fmtSlot, normalisePostcode } from "~/shared/format";
import { orderTotals, unitPrice, type RetailKind } from "~/shared/pricing";
import { AppError, alertStaff, all, areaCovers, auditStmt, bad, can, conflict, eventStmt, forbidden, ledgerStmt, like, newId, newRef, notFound, notifyStmt, one, page, parseJson, rateLimit, run, stmt, unavailable, type Ctx, requireCap } from "./core";
import { createCheckout, onPaymentPaid, paymentMeta, refundEntity } from "./payments";
import { checksCurrent, lookupPostcode, parseAreas } from "./providers";
import { availableSlots, feeFor, isCovered, minimumFor, type BranchRow } from "./retail";
import { getSettings, retailReadiness } from "./settings";

export interface OrderRow {
  id: string; ref: string; customer_id: string; branch_id: string; kind: RetailKind; driver_id: string | null; slot_date: string; slot_id: string; slot_start_min: number; slot_end_min: number;
  substitution_pref: "ask" | "refund"; addr_line1: string; addr_line2: string | null; addr_city: string; addr_postcode: string; addr_outward: string; addr_lat: number | null; addr_lng: number | null; addr_notes: string | null;
  items_pence: number; fee_pence: number; adjust_pence: number; total_pence: number; placed_total_pence: number; paid_pence: number; refunded_pence: number; receipt_pence: number | null; receipt_key: string | null; proof_key: string | null;
  status: string; payment_status: string; cancel_reason: string | null; cancelled_by: string | null; created_at: number; placed_at: number | null; delivered_at: number | null;
}
interface ItemRow { id: string; order_id: string; variant_id: string | null; name: string; variant_label: string | null; unit: string | null; image_key: string | null; qty: number; unit_cost_pence: number; unit_price_pence: number; ordered_name: string; ordered_qty: number; ordered_unit_price_pence: number; status: string }
interface SubRow { id: string; order_id: string; order_item_id: string; kind: "replacement" | "price_change"; name: string; variant_label: string | null; qty: number; unit_cost_pence: number; unit_price_pence: number; image_key: string | null; note: string | null; status: string; expires_at: number; created_at: number }

const getRow = (ctx: Ctx, id: string) => one<OrderRow>(ctx.db, "SELECT * FROM orders WHERE id = ?", id);
const netPaid = (o: Pick<OrderRow, "paid_pence" | "refunded_pence">) => o.paid_pence - o.refunded_pence;
const recalcStmt = (ctx: Ctx, orderId: string) =>
  stmt(ctx.db, "UPDATE orders SET items_pence = (SELECT COALESCE(SUM(qty * unit_price_pence), 0) FROM order_items WHERE order_id = ?1), total_pence = (SELECT COALESCE(SUM(qty * unit_price_pence), 0) FROM order_items WHERE order_id = ?1) + fee_pence + adjust_pence WHERE id = ?1", orderId);
/** Leave "awaiting substitution" once no proposal is waiting on the customer. */
const settleSubStateStmt = (ctx: Ctx, orderId: string) =>
  stmt(ctx.db, "UPDATE orders SET status = 'shopping' WHERE id = ?1 AND status = 'awaiting_substitution' AND NOT EXISTS (SELECT 1 FROM substitutions WHERE order_id = ?1 AND status = 'proposed')", orderId);

// Checkout -------------------------------------------------------------------------
export interface PlaceOrderInput { branch_id: string; address_id: string; slot_date: string; slot_id: string; substitution_pref: "ask" | "refund"; consent: boolean; expected_total_pence: number }

export async function placeOrder(ctx: Ctx, input: PlaceOrderInput) {
  const user = ctx.user!;
  if (!input.consent) throw bad("Please confirm you agree to the total and terms shown.", { consent: "Required." });
  await rateLimit(ctx, `order:${user.id}`, 15, 3600);
  const branch = await one<BranchRow>(ctx.db, "SELECT b.*, r.name AS retailer_name, r.kind, r.active AS retailer_active FROM branches b JOIN retailers r ON r.id = b.retailer_id WHERE b.id = ? AND b.published = 1 AND r.active = 1", input.branch_id);
  if (!branch) throw notFound("That store isn't available.");
  const settings = await getSettings(ctx.db);
  const readiness = await retailReadiness(ctx, settings, branch.kind);
  if (!readiness.ok || branch.checkout_enabled !== 1) throw unavailable("Ordering from this store isn't open yet.");
  const fee = feeFor(settings, branch.kind)!;
  const address = await one<{ line1: string; line2: string | null; city: string; postcode: string; outward: string; lat: number | null; lng: number | null; notes: string | null }>(
    ctx.db, "SELECT line1, line2, city, postcode, outward, lat, lng, notes FROM addresses WHERE id = ? AND user_id = ? AND deleted_at IS NULL", input.address_id, user.id);
  if (!address) throw bad("Choose a delivery address.", { address_id: "Choose an address." });
  if (!(await isCovered(ctx, address.outward))) throw bad(`We don't deliver to ${address.outward} yet.`, { address_id: "Outside our delivery area." });
  const slot = (await availableSlots(ctx, branch)).find((s) => s.slot_id === input.slot_id && s.date === input.slot_date);
  if (!slot) throw conflict("That delivery window is no longer available. Please choose another.");

  const lines = await all<{ variant_id: string; qty: number; label: string; unit: string | null; cost_pence: number; name: string; image_key: string | null }>(
    ctx.db,
    `SELECT ci.variant_id, ci.qty, v.label, v.unit, v.cost_pence, p.name, p.image_key
     FROM cart_items ci JOIN variants v ON v.id = ci.variant_id JOIN products p ON p.id = v.product_id
     WHERE ci.user_id = ? AND p.branch_id = ? AND v.active = 1 AND p.status = 'published' AND p.orderable = 1 AND p.age_restricted = 0 AND v.availability != 'out_of_stock' ORDER BY p.name`,
    user.id, branch.id);
  if (!lines.length) throw bad("Your basket for this store is empty.");
  const priced = lines.map((l) => ({ ...l, unit_price_pence: unitPrice(l.cost_pence, branch.kind) }));
  const totals = orderTotals(priced.map((l) => ({ unitPricePence: l.unit_price_pence, qty: l.qty })), fee);
  const minimum = minimumFor(settings, branch.kind);
  if (minimum != null && totals.itemsPence < minimum) throw bad("Your basket is below the minimum order value for this store.");
  // The browser's figure is only used to detect that prices changed since the page was rendered.
  if (input.expected_total_pence !== totals.totalPence) throw conflict("Prices or availability changed while you were checking out. Please review the updated total.");

  const id = newId("ord");
  const ref = newRef("SO");
  // Capacity is enforced inside the INSERT so two customers cannot take the last place in a window.
  const created = await run(
    ctx.db,
    `INSERT INTO orders (id, ref, customer_id, branch_id, kind, slot_date, slot_id, slot_start_min, slot_end_min, substitution_pref,
       addr_line1, addr_line2, addr_city, addr_postcode, addr_outward, addr_lat, addr_lng, addr_notes, items_pence, fee_pence, total_pence, placed_total_pence, status, created_at)
     SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending_payment',?
     WHERE (SELECT COUNT(*) FROM orders WHERE slot_date = ? AND slot_id = ? AND status != 'cancelled') < (SELECT capacity FROM delivery_slots WHERE id = ? AND active = 1)`,
    id, ref, user.id, branch.id, branch.kind, slot.date, slot.slot_id, slot.start_min, slot.end_min, input.substitution_pref,
    address.line1, address.line2, address.city, address.postcode, address.outward, address.lat, address.lng, address.notes, totals.itemsPence, fee, totals.totalPence, totals.totalPence, ctx.now,
    slot.date, slot.slot_id, slot.slot_id,
  );
  if (!created) throw conflict("That delivery window just filled up. Please choose another.");
  await ctx.db.batch([
    ...priced.map((l) => {
      const name = l.name;
      return stmt(ctx.db, "INSERT INTO order_items (id, order_id, variant_id, name, variant_label, unit, image_key, qty, unit_cost_pence, unit_price_pence, ordered_name, ordered_qty, ordered_unit_price_pence) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        newId("itm"), id, l.variant_id, name, l.label || null, l.unit, l.image_key, l.qty, l.cost_pence, l.unit_price_pence, name, l.qty, l.unit_price_pence);
    }),
    eventStmt(ctx, "order", id, "created", `Delivery ${fmtSlot(slot.date, slot.start_min, slot.end_min)}`),
  ]);
  try {
    const checkout = await orderCheckout(ctx, (await getRow(ctx, id))!, branch.name);
    return { id, url: checkout.url };
  } catch (e) {
    if (e instanceof AppError) return { id, url: null, paymentError: e.message };
    throw e;
  }
}

function orderCheckout(ctx: Ctx, o: OrderRow, branchName: string) {
  return createCheckout(ctx, {
    kind: "order", entityType: "order", entityId: o.id, ref: o.ref,
    lines: [{ name: `Shopping from ${branchName} (${o.ref})`, amountPence: o.items_pence }, { name: "Shopping and delivery", amountPence: o.fee_pence }].filter((l) => l.amountPence > 0),
    returnPath: `/account/orders/${o.id}`,
  });
}

/** Retry payment for an order that is still awaiting payment. */
export async function payOrder(ctx: Ctx, input: { order_id: string }) {
  const o = await getRow(ctx, input.order_id);
  if (!o || o.customer_id !== ctx.user!.id) throw notFound();
  if (o.status !== "pending_payment") throw conflict("This order doesn't need payment.");
  const settings = await getSettings(ctx.db);
  if (!(await retailReadiness(ctx, settings, o.kind)).ok) throw unavailable("Online payments aren't available right now.");
  const branch = await one<{ name: string }>(ctx.db, "SELECT name FROM branches WHERE id = ?", o.branch_id);
  return orderCheckout(ctx, o, branch?.name ?? "store");
}

// When the order is paid, remove the purchased lines from the customer's basket.
onPaymentPaid("order", async (ctx, payment) => {
  await run(ctx.db, "DELETE FROM cart_items WHERE user_id = ? AND variant_id IN (SELECT variant_id FROM order_items WHERE order_id = ?)", payment.user_id, payment.entity_id);
  const o = await getRow(ctx, payment.entity_id);
  if (o) await notifyStmt(ctx, o.customer_id, "Order placed", `Order ${o.ref} is paid and placed.`, `/account/orders/${o.id}`, "payment.received").run();
});
// An adjustment payment is the customer's fresh authorisation for a dearer substitution.
onPaymentPaid("order_adjustment", async (ctx, payment) => {
  const subId = paymentMeta(payment).substitution_id;
  if (subId) await applySubstitution(ctx, subId).catch(() => {}); // lapsed meanwhile: the overpayment is refunded by the caller
});

// Driver applications ------------------------------------------------------------------
export async function applyDriver(ctx: Ctx, input: { legal_name: string; phone: string; base_postcode: string; vehicle: string | null; areas: string | null }) {
  const user = ctx.user!;
  const geo = await lookupPostcode(ctx, input.base_postcode);
  const areas = parseAreas(input.areas);
  const existing = await one<{ status: string }>(ctx.db, "SELECT status FROM driver_profiles WHERE user_id = ?", user.id);
  if (existing && existing.status !== "rejected") throw bad("You already have a shopper/driver application.");
  if (existing) await run(ctx.db, "UPDATE driver_profiles SET legal_name=?, phone=?, base_postcode=?, vehicle=?, areas=?, status='pending', review_reason=NULL, submitted_at=?, updated_at=? WHERE user_id=?", input.legal_name, input.phone, geo.postcode, input.vehicle, JSON.stringify(areas), ctx.now, ctx.now, user.id);
  else await run(ctx.db, "INSERT INTO driver_profiles (user_id, legal_name, phone, base_postcode, vehicle, areas, submitted_at, updated_at) VALUES (?,?,?,?,?,?,?,?)", user.id, input.legal_name, input.phone, geo.postcode, input.vehicle, JSON.stringify(areas), ctx.now, ctx.now);
  await alertStaff(ctx, "applications", "New shopper/driver application", input.legal_name, `/admin/applications/driver/${user.id}`);
  return {};
}

/** Contact and working details a shopper/driver may keep up to date. The legal name is part of the vetted identity and only changes through staff. */
export async function updateDriverProfile(ctx: Ctx, input: { phone: string; base_postcode: string; vehicle: string | null; areas: string | null }) {
  const user = ctx.user!;
  const current = await one<{ status: string; base_postcode: string }>(ctx.db, "SELECT status, base_postcode FROM driver_profiles WHERE user_id = ?", user.id);
  if (!current) throw notFound();
  if (current.status === "suspended" || current.status === "rejected") throw forbidden("This shopper/driver account can't be edited.");
  const areas = parseAreas(input.areas);
  const norm = normalisePostcode(input.base_postcode);
  const postcode = norm && norm.postcode === current.base_postcode ? norm.postcode : (await lookupPostcode(ctx, input.base_postcode)).postcode;
  await run(ctx.db, "UPDATE driver_profiles SET phone = ?, base_postcode = ?, vehicle = ?, areas = ?, updated_at = ? WHERE user_id = ?", input.phone, postcode, input.vehicle, JSON.stringify(areas), ctx.now, user.id);
  return {};
}

export async function setDriverAvailable(ctx: Ctx, input: { available: boolean }) {
  await run(ctx.db, "UPDATE driver_profiles SET available = ?, updated_at = ? WHERE user_id = ?", input.available ? 1 : 0, ctx.now, ctx.user!.id);
  return {};
}

/** Approved, active, with unexpired checks and no accepted document that has since expired — the bar for receiving any order. */
const DRIVER_ELIGIBLE = `d.status = 'approved' AND u.status = 'active' AND (d.checks_expire_at IS NULL OR d.checks_expire_at > ?1) AND ${checksCurrent("driver", "d.user_id", "?1")}`;
async function eligibleDriver(ctx: Ctx, userId: string) {
  return one<{ user_id: string; legal_name: string; available: number; is_staff_shopper: number; areas: string }>(
    ctx.db,
    `SELECT d.user_id, d.legal_name, d.available, d.is_staff_shopper, d.areas FROM driver_profiles d JOIN users u ON u.id = d.user_id WHERE ${DRIVER_ELIGIBLE} AND d.user_id = ?2`,
    ctx.now, userId);
}
/** A driver who has listed service areas works only in them; one who has listed none takes any area we deliver to. */
const inDriverAreas = (areas: string, outward: string) => {
  const list = parseJson<string[]>(areas, []);
  return list.length === 0 || areaCovers(list, outward);
};

// Assignment ----------------------------------------------------------------------------
/** Claim an open order (from the queue or an offer). Exactly one driver can succeed. */
export async function driverAccept(ctx: Ctx, input: { order_id: string }) {
  const user = ctx.user!;
  const driver = await eligibleDriver(ctx, user.id);
  if (!driver) throw new AppError(403, "Your shopper/driver account isn't currently eligible for orders.");
  const offered = await one(ctx.db, "SELECT 1 FROM order_offers WHERE order_id = ? AND driver_id = ? AND status = 'offered'", input.order_id, user.id);
  if (!offered && !driver.available) throw conflict("Switch yourself to available to take orders from the queue.");
  // The open queue is limited to the driver's own areas. An order staff offered to them directly is theirs to take wherever it is.
  if (!offered) {
    const target = await one<{ addr_outward: string }>(ctx.db, "SELECT addr_outward FROM orders WHERE id = ? AND status = 'placed' AND driver_id IS NULL", input.order_id);
    if (target && !inDriverAreas(driver.areas, target.addr_outward)) throw forbidden("This order is outside the areas you've said you cover.");
  }
  const claimed = await run(ctx.db, "UPDATE orders SET driver_id = ?, status = 'assigned' WHERE id = ? AND driver_id IS NULL AND status = 'placed'", user.id, input.order_id);
  if (!claimed) throw conflict("This order has already been taken.");
  const o = (await getRow(ctx, input.order_id))!;
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE order_offers SET status = 'accepted', responded_at = ? WHERE order_id = ? AND driver_id = ? AND status = 'offered'", ctx.now, o.id, user.id),
    stmt(ctx.db, "UPDATE order_offers SET status = 'withdrawn', responded_at = ? WHERE order_id = ? AND status = 'offered'", ctx.now, o.id),
    eventStmt(ctx, "order", o.id, "assigned", `${driver.legal_name.split(" ")[0]} will shop this order`),
    notifyStmt(ctx, o.customer_id, "Shopper assigned", `A shopper has been assigned to order ${o.ref}.`, `/account/orders/${o.id}`, "order.assigned"),
  ]);
  return {};
}

export async function driverDecline(ctx: Ctx, input: { order_id: string }) {
  const changed = await run(ctx.db, "UPDATE order_offers SET status = 'declined', responded_at = ? WHERE order_id = ? AND driver_id = ? AND status = 'offered'", ctx.now, input.order_id, ctx.user!.id);
  if (!changed) throw conflict("This offer is no longer open.");
  await eventStmt(ctx, "order", input.order_id, "offer_declined").run();
  return {};
}

export async function staffOfferOrder(ctx: Ctx, input: { order_id: string; driver_id: string; reason: string | null }) {
  const o = await getRow(ctx, input.order_id);
  if (!o) throw notFound();
  if (o.status !== "placed" || o.driver_id) throw conflict("Only placed, unassigned orders can be offered. Unassign the current shopper first.");
  const driver = await eligibleDriver(ctx, input.driver_id);
  if (!driver) throw bad("That person isn't an approved, active shopper/driver with valid checks.");
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE order_offers SET status = 'withdrawn', responded_at = ? WHERE order_id = ? AND driver_id = ? AND status = 'offered'", ctx.now, o.id, driver.user_id),
    stmt(ctx.db, "INSERT INTO order_offers (id, order_id, driver_id, status, offered_by, created_at) VALUES (?,?,?,'offered',?,?)", newId("oof"), o.id, driver.user_id, ctx.user!.id, ctx.now),
    eventStmt(ctx, "order", o.id, "offered", `Offered to ${driver.legal_name}`),
    auditStmt(ctx, "order.offer", "order", o.id, input.reason, { driver: driver.user_id }),
    notifyStmt(ctx, driver.user_id, "Order offered to you", `Order ${o.ref} for ${fmtSlot(o.slot_date, o.slot_start_min, o.slot_end_min)}.`, "/driver"),
  ]);
  if (driver.user_id === ctx.user!.id) await driverAccept(ctx, { order_id: o.id });
  return {};
}

export async function staffUnassignOrder(ctx: Ctx, input: { order_id: string; reason: string }) {
  const o = await getRow(ctx, input.order_id);
  if (!o || !o.driver_id) throw notFound();
  const changed = await run(ctx.db, "UPDATE orders SET driver_id = NULL, status = 'placed' WHERE id = ? AND driver_id = ? AND status IN ('assigned','shopping','awaiting_substitution')", o.id, o.driver_id);
  if (!changed) throw conflict("This order can't be reassigned at this stage.");
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE substitutions SET status = 'withdrawn', decided_at = ? WHERE order_id = ? AND status = 'proposed'", ctx.now, o.id),
    stmt(ctx.db, "DELETE FROM locations WHERE entity_type = 'order' AND entity_id = ?", o.id),
    eventStmt(ctx, "order", o.id, "unassigned", input.reason),
    auditStmt(ctx, "order.unassign", "order", o.id, input.reason, { driver: o.driver_id }),
    notifyStmt(ctx, o.driver_id, "Order reassigned", `Order ${o.ref} has been taken off your list.`, "/driver"),
  ]);
  return {};
}

// Shopping ------------------------------------------------------------------------------
async function driverOrder(ctx: Ctx, orderId: string, statuses: string[]) {
  const o = await getRow(ctx, orderId);
  if (!o || o.driver_id !== ctx.user!.id) throw notFound();
  if (!statuses.includes(o.status)) throw conflict("That isn't possible at this stage of the order.");
  if (!(await eligibleDriver(ctx, ctx.user!.id))) throw new AppError(403, "Your shopper/driver account isn't currently eligible.");
  return o;
}
async function driverItem(ctx: Ctx, itemId: string) {
  const item = await one<ItemRow>(ctx.db, "SELECT * FROM order_items WHERE id = ?", itemId);
  if (!item) throw notFound();
  const o = await driverOrder(ctx, item.order_id, ["shopping", "awaiting_substitution"]);
  return { item, o };
}

export async function startShopping(ctx: Ctx, input: { order_id: string }) {
  const o = await driverOrder(ctx, input.order_id, ["assigned"]);
  const changed = await run(ctx.db, "UPDATE orders SET status = 'shopping' WHERE id = ? AND status = 'assigned'", o.id);
  if (!changed) throw conflict("This order was updated elsewhere.");
  await ctx.db.batch([eventStmt(ctx, "order", o.id, "shopping"), notifyStmt(ctx, o.customer_id, "Shopping has started", `Your shopper is in store for order ${o.ref}.`, `/account/orders/${o.id}`)]);
  return {};
}

/** Record that an item was found, with the price actually on the shelf. A dearer price needs customer approval first. */
export async function itemFound(ctx: Ctx, input: { item_id: string; unit_cost_pence: number | null }) {
  const { item, o } = await driverItem(ctx, input.item_id);
  if (item.status !== "pending") throw conflict("This item has already been dealt with.");
  if (await one(ctx.db, "SELECT 1 FROM substitutions WHERE order_item_id = ? AND status = 'proposed'", item.id)) throw conflict("This item is waiting for the customer's decision.");
  const actual = input.unit_cost_pence ?? item.unit_cost_pence;
  if (actual <= 0) throw bad("Enter the shelf price.");
  if (actual > item.unit_cost_pence) {
    await createProposal(ctx, o, item, { kind: "price_change", name: item.name, variant_label: item.variant_label, qty: item.qty, unit_cost_pence: actual, image_key: null, note: "The shelf price is higher than listed." });
    return { approvalRequired: true };
  }
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE order_items SET status = 'found', unit_cost_pence = ?, unit_price_pence = ? WHERE id = ? AND status = 'pending'", actual, unitPrice(actual, o.kind), item.id),
    recalcStmt(ctx, o.id),
  ]);
  return { approvalRequired: false };
}

export async function itemUnavailable(ctx: Ctx, input: { item_id: string }) {
  const { item, o } = await driverItem(ctx, input.item_id);
  if (!["pending", "found"].includes(item.status)) throw conflict("This item has already been dealt with.");
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE substitutions SET status = 'withdrawn', decided_at = ? WHERE order_item_id = ? AND status = 'proposed'", ctx.now, item.id),
    stmt(ctx.db, "UPDATE order_items SET status = 'unavailable', qty = 0 WHERE id = ?", item.id),
    recalcStmt(ctx, o.id),
    settleSubStateStmt(ctx, o.id),
    eventStmt(ctx, "order", o.id, "item_unavailable", item.name),
  ]);
  return {};
}

async function createProposal(ctx: Ctx, o: OrderRow, item: ItemRow, p: { kind: "replacement" | "price_change"; name: string; variant_label: string | null; qty: number; unit_cost_pence: number; image_key: string | null; note: string | null }) {
  const settings = await getSettings(ctx.db);
  const id = newId("sub");
  if (p.image_key) {
    const ok = await run(ctx.db, "UPDATE uploads SET entity_type = 'order', entity_id = ? WHERE key = ? AND user_id = ? AND purpose = 'substitution' AND entity_id IS NULL", o.id, p.image_key, ctx.user!.id);
    if (!ok) throw bad("Upload the photo again.");
  }
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE substitutions SET status = 'withdrawn', decided_at = ? WHERE order_item_id = ? AND status = 'proposed'", ctx.now, item.id),
    stmt(ctx.db, "INSERT INTO substitutions (id, order_id, order_item_id, kind, name, variant_label, qty, unit_cost_pence, unit_price_pence, image_key, note, proposed_by, expires_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      id, o.id, item.id, p.kind, p.name, p.variant_label, p.qty, p.unit_cost_pence, unitPrice(p.unit_cost_pence, o.kind), p.image_key, p.note, ctx.user!.id, ctx.now + (settings.substitution_timeout_minutes ?? 10) * 60_000, ctx.now),
    stmt(ctx.db, "UPDATE orders SET status = 'awaiting_substitution' WHERE id = ? AND status = 'shopping'", o.id),
    eventStmt(ctx, "order", o.id, p.kind === "replacement" ? "substitution_proposed" : "price_change_proposed", `${item.name} → ${p.name}`),
    notifyStmt(ctx, o.customer_id, "Your shopper needs a decision", `${item.name} ${p.kind === "replacement" ? "isn't available — a replacement is suggested" : "costs more than listed"}. Please respond for order ${o.ref}.`, `/account/orders/${o.id}`, "order.substitution"),
  ]);
  return id;
}

export async function proposeSubstitution(ctx: Ctx, input: { item_id: string; name: string; variant_label: string | null; qty: number; unit_cost_pence: number; image_key: string | null; note: string | null }) {
  const { item, o } = await driverItem(ctx, input.item_id);
  if (item.status !== "pending") throw conflict("This item has already been dealt with.");
  if (o.substitution_pref !== "ask") throw bad("This customer asked for a refund rather than replacements. Mark the item unavailable instead.");
  if (input.unit_cost_pence <= 0) throw bad("Enter the replacement's shelf price.", { unit_cost_gbp: "Required." });
  const id = await createProposal(ctx, o, item, { kind: "replacement", name: input.name, variant_label: input.variant_label, qty: input.qty, unit_cost_pence: input.unit_cost_pence, image_key: input.image_key, note: input.note });
  return { id };
}

/** Apply an approved proposal to its order line. Guarded so it happens at most once. */
async function applySubstitution(ctx: Ctx, subId: string): Promise<void> {
  const sub = await one<SubRow>(ctx.db, "UPDATE substitutions SET status = 'approved', decided_at = ? WHERE id = ? AND status = 'proposed' RETURNING *", ctx.now, subId);
  if (!sub) throw conflict("This suggestion is no longer open.");
  const o = (await getRow(ctx, sub.order_id))!;
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE order_items SET name = ?, variant_label = ?, qty = ?, unit_cost_pence = ?, unit_price_pence = ?, image_key = COALESCE(?, image_key), status = ? WHERE id = ?",
      sub.name, sub.variant_label, sub.qty, sub.unit_cost_pence, sub.unit_price_pence, sub.kind === "replacement" ? sub.image_key : null, sub.kind === "replacement" ? "substituted" : "found", sub.order_item_id),
    recalcStmt(ctx, o.id),
    settleSubStateStmt(ctx, o.id),
    eventStmt(ctx, "order", o.id, sub.kind === "replacement" ? "substitution_approved" : "price_change_approved", sub.name, o.customer_id),
    ...(o.driver_id ? [notifyStmt(ctx, o.driver_id, "Customer approved", `${sub.name} approved for order ${o.ref}.`, `/driver/orders/${o.id}`)] : []),
  ]);
}

async function rejectSubstitution(ctx: Ctx, sub: SubRow, status: "rejected" | "expired", actorId: string | null) {
  const changed = await run(ctx.db, "UPDATE substitutions SET status = ?, decided_at = ? WHERE id = ? AND status = 'proposed'", status, ctx.now, sub.id);
  if (!changed) return;
  const o = (await getRow(ctx, sub.order_id))!;
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE order_items SET status = 'unavailable', qty = 0 WHERE id = ?", sub.order_item_id),
    recalcStmt(ctx, o.id),
    settleSubStateStmt(ctx, o.id),
    eventStmt(ctx, "order", o.id, status === "expired" ? "substitution_expired" : "substitution_rejected", `${sub.name} — item removed and will be refunded`, actorId),
    ...(o.driver_id ? [notifyStmt(ctx, o.driver_id, status === "expired" ? "No reply — leave the item" : "Customer declined", `Don't buy ${sub.name} for order ${o.ref}. The item will be refunded.`, `/driver/orders/${o.id}`)] : []),
  ]);
}

export async function decideSubstitution(ctx: Ctx, input: { substitution_id: string; approve: boolean }) {
  const sub = await one<SubRow>(ctx.db, "SELECT * FROM substitutions WHERE id = ?", input.substitution_id);
  const o = sub ? await getRow(ctx, sub.order_id) : null;
  if (!sub || !o || o.customer_id !== ctx.user!.id) throw notFound();
  if (sub.status !== "proposed" || sub.expires_at <= ctx.now) throw conflict("This suggestion has expired.");
  if (!input.approve) {
    await rejectSubstitution(ctx, sub, "rejected", ctx.user!.id);
    return { url: null };
  }
  const item = (await one<ItemRow>(ctx.db, "SELECT * FROM order_items WHERE id = ?", sub.order_item_id))!;
  const newTotal = o.total_pence - item.qty * item.unit_price_pence + sub.qty * sub.unit_price_pence;
  const extra = newTotal - netPaid(o);
  if (extra <= 0) {
    await applySubstitution(ctx, sub.id);
    return { url: null };
  }
  // Dearer than what has been paid: the customer must authorise the difference before anything is bought.
  const checkout = await createCheckout(ctx, {
    kind: "order_adjustment", entityType: "order", entityId: o.id, ref: o.ref,
    lines: [{ name: `Price difference — ${sub.name} (${o.ref})`, amountPence: Math.max(extra, 30) }],
    returnPath: `/account/orders/${o.id}`, meta: { substitution_id: sub.id },
  });
  await run(ctx.db, "UPDATE substitutions SET expires_at = MAX(expires_at, ?) WHERE id = ? AND status = 'proposed'", ctx.now + 20 * 60_000, sub.id);
  return { url: checkout.url };
}

export async function markPurchased(ctx: Ctx, input: { order_id: string; receipt_pence: number; receipt_key: string | null }) {
  const o = await driverOrder(ctx, input.order_id, ["shopping"]);
  const items = await all<ItemRow>(ctx.db, "SELECT * FROM order_items WHERE order_id = ?", o.id);
  if (items.some((i) => i.status === "pending")) throw conflict("Deal with every item on the list first.");
  if (await one(ctx.db, "SELECT 1 FROM substitutions WHERE order_id = ? AND status = 'proposed'", o.id)) throw conflict("The customer still has a decision to make.");
  if (items.every((i) => i.qty === 0)) {
    await doCancelOrder(ctx, o, "None of the items were available", ["shopping"]);
    return { cancelled: true };
  }
  if (input.receipt_pence <= 0) throw bad("Enter the till receipt total.", { receipt_gbp: "Required." });
  if (netPaid(o) < o.total_pence) throw conflict("The customer hasn't paid for an approved change yet. Don't buy the dearer item until they have.");
  if (input.receipt_key) {
    const ok = await run(ctx.db, "UPDATE uploads SET entity_type = 'order', entity_id = ? WHERE key = ? AND user_id = ? AND purpose = 'receipt' AND entity_id IS NULL", o.id, input.receipt_key, ctx.user!.id);
    if (!ok) throw bad("Upload the receipt photo again.");
  }
  const changed = await run(ctx.db, "UPDATE orders SET status = 'purchased', receipt_pence = ?, receipt_key = ? WHERE id = ? AND status = 'shopping'", input.receipt_pence, input.receipt_key, o.id);
  if (!changed) throw conflict("This order was updated elsewhere.");
  await ctx.db.batch([eventStmt(ctx, "order", o.id, "purchased"), notifyStmt(ctx, o.customer_id, "Shopping complete", `Your items for order ${o.ref} have been bought.`, `/account/orders/${o.id}`)]);
  // Return anything paid for but not bought (unavailable items, cheaper shelf prices).
  const excess = netPaid(o) - o.total_pence;
  if (excess > 0) await refundEntity(ctx, "order", o.id, excess, "Items unavailable or cheaper than expected", `reconcile:${o.id}`, null);
  return { cancelled: false };
}

export async function markEnRoute(ctx: Ctx, input: { order_id: string }) {
  const o = await driverOrder(ctx, input.order_id, ["purchased"]);
  const changed = await run(ctx.db, "UPDATE orders SET status = 'en_route' WHERE id = ? AND status = 'purchased'", o.id);
  if (!changed) throw conflict("This order was updated elsewhere.");
  await ctx.db.batch([eventStmt(ctx, "order", o.id, "en_route"), notifyStmt(ctx, o.customer_id, "Out for delivery", `Order ${o.ref} is on its way.`, `/account/orders/${o.id}`)]);
  return {};
}

export async function markDelivered(ctx: Ctx, input: { order_id: string; proof_key: string | null; note: string | null }) {
  const o = await driverOrder(ctx, input.order_id, ["en_route"]);
  if (!input.proof_key && !input.note) throw bad("Add a delivery photo or a note saying who received the order.", { note: "Photo or note required." });
  if (input.proof_key) {
    const ok = await run(ctx.db, "UPDATE uploads SET entity_type = 'order', entity_id = ? WHERE key = ? AND user_id = ? AND purpose = 'proof' AND entity_id IS NULL", o.id, input.proof_key, ctx.user!.id);
    if (!ok) throw bad("Upload the delivery photo again.");
  }
  const changed = await run(ctx.db, "UPDATE orders SET status = 'delivered', delivered_at = ?, proof_key = ? WHERE id = ? AND status = 'en_route'", ctx.now, input.proof_key, o.id);
  if (!changed) throw conflict("This order was updated elsewhere.");
  const settings = await getSettings(ctx.db);
  const driver = await one<{ is_staff_shopper: number }>(ctx.db, "SELECT is_staff_shopper FROM driver_profiles WHERE user_id = ?", o.driver_id);
  const margin = (await one<{ m: number }>(ctx.db, "SELECT COALESCE(SUM(qty * (unit_price_pence - unit_cost_pence)), 0) AS m FROM order_items WHERE order_id = ?", o.id))?.m ?? 0;
  const external = driver?.is_staff_shopper !== 1;
  await ctx.db.batch([
    stmt(ctx.db, "DELETE FROM locations WHERE entity_type = 'order' AND entity_id = ?", o.id),
    eventStmt(ctx, "order", o.id, "delivered", input.note),
    notifyStmt(ctx, o.customer_id, "Delivered", `Order ${o.ref} has been delivered.`, `/account/orders/${o.id}`, "order.delivered"),
    ledgerStmt(ctx, `retail_margin:${o.id}`, "retail_margin", "order", o.id, margin),
    ledgerStmt(ctx, `retail_fee:${o.id}`, "retail_fee", "order", o.id, o.fee_pence + o.adjust_pence),
    ledgerStmt(ctx, `receipt_cost:${o.id}`, "receipt_cost", "order", o.id, -(o.receipt_pence ?? 0), null, external ? "Paid by driver — reimbursement owed" : "Paid by SoConvenient staff"),
    // Earnings rows are only created from a configured rate and a real receipt — never estimated.
    ...(external && o.receipt_pence ? [stmt(ctx.db, "INSERT OR IGNORE INTO driver_earnings (id, driver_id, order_id, type, amount_pence, created_at) VALUES (?,?,?,'reimbursement',?,?)", newId("ern"), o.driver_id, o.id, o.receipt_pence, ctx.now)] : []),
    ...(external && settings.driver_fee_pence != null ? [
      stmt(ctx.db, "INSERT OR IGNORE INTO driver_earnings (id, driver_id, order_id, type, amount_pence, created_at) VALUES (?,?,?,'fee',?,?)", newId("ern"), o.driver_id, o.id, settings.driver_fee_pence, ctx.now),
      ledgerStmt(ctx, `driver_fee:${o.id}`, "driver_fee", "order", o.id, -settings.driver_fee_pence),
    ] : []),
  ]);
  return {};
}

// Cancellation ---------------------------------------------------------------------------
async function doCancelOrder(ctx: Ctx, o: OrderRow, reason: string, from: string[]) {
  const changed = await run(ctx.db, `UPDATE orders SET status = 'cancelled', cancel_reason = ?, cancelled_by = ? WHERE id = ? AND status IN (${from.map(() => "?").join(",")})`, reason, ctx.user?.id ?? null, o.id, ...from);
  if (!changed) throw conflict("This order can no longer be cancelled here.");
  const others = [o.customer_id, o.driver_id].filter((id): id is string => Boolean(id) && id !== ctx.user?.id);
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE substitutions SET status = 'withdrawn', decided_at = ? WHERE order_id = ? AND status = 'proposed'", ctx.now, o.id),
    stmt(ctx.db, "UPDATE order_offers SET status = 'withdrawn', responded_at = ? WHERE order_id = ? AND status = 'offered'", ctx.now, o.id),
    stmt(ctx.db, "DELETE FROM locations WHERE entity_type = 'order' AND entity_id = ?", o.id),
    eventStmt(ctx, "order", o.id, "cancelled", reason),
    ...others.map((id) => notifyStmt(ctx, id, "Order cancelled", `Order ${o.ref} was cancelled: ${reason}`, id === o.customer_id ? `/account/orders/${o.id}` : "/driver", "order.cancelled")),
  ]);
  // Goods already bought are a real cost even though the order never completes: record it, and what an external shopper is owed.
  if (o.receipt_pence && o.driver_id && ["purchased", "en_route"].includes(o.status)) {
    const driver = await one<{ is_staff_shopper: number }>(ctx.db, "SELECT is_staff_shopper FROM driver_profiles WHERE user_id = ?", o.driver_id);
    const external = driver?.is_staff_shopper !== 1;
    await ctx.db.batch([
      ledgerStmt(ctx, `receipt_cost:${o.id}`, "receipt_cost", "order", o.id, -o.receipt_pence, null, external ? "Order cancelled after purchase — paid by driver, reimbursement owed" : "Order cancelled after purchase — paid by SoConvenient staff"),
      ...(external ? [stmt(ctx.db, "INSERT OR IGNORE INTO driver_earnings (id, driver_id, order_id, type, amount_pence, created_at) VALUES (?,?,?,'reimbursement',?,?)", newId("ern"), o.driver_id, o.id, o.receipt_pence, ctx.now)] : []),
    ]);
  }
  if (netPaid(o) > 0) await refundEntity(ctx, "order", o.id, netPaid(o), `Order cancelled: ${reason}`, `cancel:${o.id}`, ctx.user?.id ?? null);
}

export async function cancelOrder(ctx: Ctx, input: { order_id: string; reason: string }) {
  const o = await getRow(ctx, input.order_id);
  if (!o || o.customer_id !== ctx.user!.id) throw notFound();
  await doCancelOrder(ctx, o, input.reason, ["pending_payment", "placed", "assigned"]);
  return {};
}

export async function staffCancelOrder(ctx: Ctx, input: { order_id: string; reason: string }) {
  const o = await getRow(ctx, input.order_id);
  if (!o) throw notFound();
  await doCancelOrder(ctx, o, input.reason, ["pending_payment", "placed", "assigned", "shopping", "awaiting_substitution", "purchased", "en_route"]);
  await auditStmt(ctx, "order.cancel", "order", o.id, input.reason).run();
  return {};
}

/** Goodwill or correction refund: lowers the agreed total by the same amount so the books stay reconciled. */
export async function staffRefundOrder(ctx: Ctx, input: { order_id: string; amount_pence: number; reason: string; idem_key: string }) {
  const o = await getRow(ctx, input.order_id);
  if (!o) throw notFound();
  // A repeated request (double-click, retry) reports the original outcome before anything else is checked.
  const prior = await one(ctx.db, "SELECT 1 FROM audit_log WHERE action = 'order.refund' AND entity_id = ? AND meta LIKE ? ESCAPE '\\'", o.id, like(`"idem":"${input.idem_key}"`));
  if (prior) return { duplicate: true };
  // A cancelled order is refunded in full automatically; staff only step in when that refund did not go through.
  const cancelled = o.status === "cancelled";
  if (cancelled && netPaid(o) <= 0) throw conflict("This cancelled order has already been refunded in full.");
  if (input.amount_pence > netPaid(o) || (!cancelled && input.amount_pence > o.total_pence)) throw bad("The refund exceeds what the customer has paid.", { amount_gbp: "Too high." });
  // Money first: the agreed total only drops by what Stripe actually returned.
  const res = await refundEntity(ctx, "order", o.id, input.amount_pence, input.reason, `staff:${input.idem_key}`, ctx.user!.id);
  if (res.refundedPence > 0) {
    await ctx.db.batch([
      ...(cancelled ? [] : [stmt(ctx.db, "UPDATE orders SET adjust_pence = adjust_pence - ?, total_pence = total_pence - ? WHERE id = ?", res.refundedPence, res.refundedPence, o.id)]),
      auditStmt(ctx, "order.refund", "order", o.id, input.reason, { amount: res.refundedPence, idem: input.idem_key }),
    ]);
  }
  if (!res.complete) {
    await auditStmt(ctx, "order.refund_failed", "order", o.id, input.reason, { requested: input.amount_pence, refunded: res.refundedPence }).run();
    throw new AppError(502, "Stripe did not complete the refund. It has been logged as an exception — check the transactions page before retrying.");
  }
  await notifyStmt(ctx, o.customer_id, "Refund issued", `A refund was issued for order ${o.ref}.`, `/account/orders/${o.id}`, "payment.refunded").run();
  return {};
}

/** Housekeeping: lapse unanswered substitutions (item removed, never silently substituted) and abandon unpaid checkouts. */
export async function expireStaleOrders(ctx: Ctx, orderId?: string): Promise<void> {
  const lapsed = await all<SubRow>(ctx.db, `SELECT * FROM substitutions WHERE status = 'proposed' AND expires_at <= ? ${orderId ? "AND order_id = ?" : ""} LIMIT 50`, ...(orderId ? [ctx.now, orderId] : [ctx.now]));
  for (const sub of lapsed) await rejectSubstitution(ctx, sub, "expired", null);
  if (orderId) return;
  const abandoned = await all<OrderRow>(ctx.db, "SELECT * FROM orders WHERE status = 'pending_payment' AND created_at < ? LIMIT 25", ctx.now - 45 * 60_000);
  for (const o of abandoned) await doCancelOrder({ ...ctx, user: null }, o, "Payment was not completed", ["pending_payment"]).catch(() => {});
}

// Reads --------------------------------------------------------------------------------------
export type OrderViewer = "customer" | "driver" | "prospect" | "staff";

export async function getOrder(ctx: Ctx, id: string) {
  const user = ctx.user!;
  await expireStaleOrders(ctx, id);
  const o = await getRow(ctx, id);
  if (!o) throw notFound();
  let viewer: OrderViewer;
  if (o.customer_id === user.id) viewer = "customer";
  else if (o.driver_id === user.id) viewer = "driver";
  else if (can(user, "orders.view")) viewer = "staff";
  else if (o.status === "placed" && !o.driver_id && (await eligibleDriver(ctx, user.id))) viewer = "prospect"; // open queue / offered: limited view
  else throw notFound();
  const full = viewer !== "prospect";
  const [branch, items, subs, events, payments, customer, driver, location, offers, cases] = await Promise.all([
    one<{ name: string; address: string; postcode: string; slug: string; lat: number | null; lng: number | null }>(ctx.db, "SELECT name, address, postcode, slug, lat, lng FROM branches WHERE id = ?", o.branch_id),
    all<ItemRow>(ctx.db, "SELECT * FROM order_items WHERE order_id = ? ORDER BY rowid", id),
    full ? all<SubRow>(ctx.db, "SELECT * FROM substitutions WHERE order_id = ? ORDER BY created_at DESC", id) : [],
    full ? all<{ type: string; note: string | null; created_at: number; actor: string | null }>(ctx.db, "SELECT e.type, e.note, e.created_at, u.name AS actor FROM events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.entity_type = 'order' AND e.entity_id = ? ORDER BY e.created_at, e.rowid", id) : [],
    viewer === "customer" || viewer === "staff" ? all<{ id: string; kind: string; amount_pence: number; status: string; refunded_pence: number; created_at: number; paid_at: number | null }>(ctx.db, "SELECT id, kind, amount_pence, status, refunded_pence, created_at, paid_at FROM payments WHERE entity_type = 'order' AND entity_id = ? AND status != 'expired' ORDER BY created_at", id) : [],
    one<{ name: string; phone: string | null }>(ctx.db, "SELECT name, phone FROM users WHERE id = ?", o.customer_id),
    o.driver_id ? one<{ legal_name: string; phone: string; is_staff_shopper: number }>(ctx.db, "SELECT legal_name, phone, is_staff_shopper FROM driver_profiles WHERE user_id = ?", o.driver_id) : null,
    full ? one<{ lat: number; lng: number; accuracy: number | null; recorded_at: number; sharing: number }>(ctx.db, "SELECT lat, lng, accuracy, recorded_at, sharing FROM locations WHERE entity_type = 'order' AND entity_id = ?", id) : null,
    viewer === "staff" ? all<{ id: string; status: string; created_at: number; legal_name: string }>(ctx.db, "SELECT oo.id, oo.status, oo.created_at, d.legal_name FROM order_offers oo JOIN driver_profiles d ON d.user_id = oo.driver_id WHERE oo.order_id = ? ORDER BY oo.created_at DESC", id) : [],
    full ? all<{ id: string; ref: string; status: string }>(ctx.db, `SELECT id, ref, status FROM support_cases WHERE entity_type = 'order' AND entity_id = ? ${viewer === "staff" ? "" : "AND user_id = ?"}`, ...(viewer === "staff" ? [id] : [id, user.id])) : [],
  ]);
  const worker = viewer === "driver" || viewer === "staff";
  return {
    viewer,
    order: {
      id: o.id, ref: o.ref, status: o.status, payment_status: o.payment_status, kind: o.kind, slot: fmtSlot(o.slot_date, o.slot_start_min, o.slot_end_min), substitution_pref: o.substitution_pref,
      items_pence: o.items_pence, fee_pence: o.fee_pence, adjust_pence: o.adjust_pence, total_pence: o.total_pence, placed_total_pence: o.placed_total_pence, paid_pence: o.paid_pence, refunded_pence: o.refunded_pence,
      due_pence: Math.max(0, o.total_pence - netPaid(o)), receipt_pence: worker ? o.receipt_pence : null, receipt_key: worker ? o.receipt_key : null, proof_key: full ? o.proof_key : null,
      cancel_reason: o.cancel_reason, created_at: o.created_at, placed_at: o.placed_at, delivered_at: o.delivered_at,
      address: full ? { line1: o.addr_line1, line2: o.addr_line2, city: o.addr_city, postcode: o.addr_postcode, notes: o.addr_notes, lat: o.addr_lat, lng: o.addr_lng } : null,
      area: `${o.addr_city}, ${o.addr_outward}`,
    },
    branch,
    items: items.map((i) => ({ ...i, unit_cost_pence: worker ? i.unit_cost_pence : null })),
    substitutions: subs.map((s) => ({ ...s, unit_cost_pence: worker ? s.unit_cost_pence : null })),
    events, payments, offers, cases,
    customer: viewer === "customer" ? null : { name: full ? customer!.name : customer!.name.split(" ")[0], phone: viewer === "driver" && ["delivered", "cancelled"].includes(o.status) ? null : full ? customer!.phone : null },
    driver: driver ? { name: viewer === "customer" ? driver.legal_name.split(" ")[0] : driver.legal_name, phone: viewer === "staff" ? driver.phone : null, staff: driver.is_staff_shopper === 1 } : null,
    location: location?.sharing ? location : null,
    canMessage: full && (Boolean(o.driver_id) || viewer === "staff" || viewer === "customer"),
    now: ctx.now,
  };
}

export async function listCustomerOrders(ctx: Ctx, input: { page?: number | null }) {
  const pg = page(input, 20);
  const items = await all<{ id: string; ref: string; status: string; payment_status: string; total_pence: number; slot_date: string; slot_start_min: number; slot_end_min: number; branch: string; item_count: number; created_at: number }>(
    ctx.db,
    `SELECT o.id, o.ref, o.status, o.payment_status, o.total_pence, o.slot_date, o.slot_start_min, o.slot_end_min, b.name AS branch, (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id) AS item_count, o.created_at
     FROM orders o JOIN branches b ON b.id = o.branch_id WHERE o.customer_id = ? ORDER BY o.created_at DESC LIMIT ? OFFSET ?`,
    ctx.user!.id, pg.limit + 1, pg.offset);
  return { items: items.slice(0, pg.limit), page: pg.page, hasMore: items.length > pg.limit };
}

const ORDER_CARD = `o.id, o.ref, o.status, o.slot_date, o.slot_start_min, o.slot_end_min, b.name AS branch, b.postcode AS branch_postcode, o.addr_city || ', ' || o.addr_outward AS area, o.addr_outward AS outward,
  (SELECT COALESCE(SUM(i.ordered_qty), 0) FROM order_items i WHERE i.order_id = o.id) AS item_count`;
export interface OrderCard { id: string; ref: string; status: string; slot_date: string; slot_start_min: number; slot_end_min: number; branch: string; branch_postcode: string; area: string; outward: string; item_count: number }

export async function driverWorkspace(ctx: Ctx) {
  const user = ctx.user!;
  const profile = await one<{ status: string; legal_name: string; phone: string; base_postcode: string; vehicle: string | null; areas: string; review_reason: string | null; available: number; checks_expire_at: number | null; is_staff_shopper: number }>(ctx.db, "SELECT * FROM driver_profiles WHERE user_id = ?", user.id);
  if (!profile) return { profile: null };
  const documents = await all<{ id: string; kind: string; status: string; expires_at: number | null; note: string | null; created_at: number; upload_key: string; filename: string | null }>(
    ctx.db, "SELECT d.id, d.kind, d.status, d.expires_at, d.note, d.created_at, d.upload_key, up.filename FROM documents d JOIN uploads up ON up.key = d.upload_key WHERE d.user_id = ? AND d.context = 'driver' AND d.removed_at IS NULL ORDER BY d.created_at DESC LIMIT 100", user.id);
  const base = { profile: { ...profile, areas: parseJson<string[]>(profile.areas, []) }, documents, now: ctx.now };
  const eligible = Boolean(await eligibleDriver(ctx, user.id));
  if (eligible) await expireStaleOrders(ctx);
  const settings = await getSettings(ctx.db);
  // Work already taken on, history and earnings stay visible whatever the account's current eligibility;
  // only new work (offers and the open queue) depends on it.
  const [offers, queue, active, history, earnings] = await Promise.all([
    eligible
      ? all<OrderCard>(ctx.db, `SELECT ${ORDER_CARD} FROM order_offers oo JOIN orders o ON o.id = oo.order_id JOIN branches b ON b.id = o.branch_id WHERE oo.driver_id = ? AND oo.status = 'offered' AND o.status = 'placed' AND o.driver_id IS NULL ORDER BY o.slot_date, o.slot_start_min`, user.id)
      : [],
    eligible && profile.available
      ? all<OrderCard>(ctx.db, `SELECT ${ORDER_CARD} FROM orders o JOIN branches b ON b.id = o.branch_id WHERE o.status = 'placed' AND o.driver_id IS NULL AND NOT EXISTS (SELECT 1 FROM order_offers oo WHERE oo.order_id = o.id AND oo.driver_id = ? AND oo.status IN ('offered','declined')) ORDER BY o.slot_date, o.slot_start_min LIMIT 300`, user.id)
        .then((open) => open.filter((o) => inDriverAreas(profile.areas, o.outward)).slice(0, 50))
      : [],
    all<OrderCard>(ctx.db, `SELECT ${ORDER_CARD} FROM orders o JOIN branches b ON b.id = o.branch_id WHERE o.driver_id = ? AND o.status IN ('assigned','shopping','awaiting_substitution','purchased','en_route') ORDER BY o.slot_date, o.slot_start_min`, user.id),
    all<OrderCard & { delivered_at: number | null; receipt_pence: number | null }>(ctx.db, `SELECT ${ORDER_CARD}, o.delivered_at, o.receipt_pence FROM orders o JOIN branches b ON b.id = o.branch_id WHERE o.driver_id = ? AND o.status IN ('delivered','cancelled') ORDER BY o.created_at DESC LIMIT 100`, user.id),
    all<{ id: string; order_id: string; type: string; amount_pence: number; status: string; settlement_ref: string | null; settled_at: number | null; created_at: number; ref: string }>(ctx.db, "SELECT e.id, e.order_id, e.type, e.amount_pence, e.status, e.settlement_ref, e.settled_at, e.created_at, o.ref FROM driver_earnings e JOIN orders o ON o.id = e.order_id WHERE e.driver_id = ? ORDER BY e.created_at DESC LIMIT 200", user.id),
  ]);
  return { ...base, eligible, offers, queue, active, history, earnings, feeConfigured: settings.driver_fee_pence != null, settlementEnabled: settings.driver_settlement_enabled };
}

export async function staffListOrders(ctx: Ctx, input: { status?: string | null; q?: string | null; page?: number | null }) {
  requireCap(ctx, "orders.view");
  const pg = page(input, 25);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (input.status === "unassigned") where.push("o.status = 'placed' AND o.driver_id IS NULL");
  else if (input.status) {
    where.push("o.status = ?");
    args.push(input.status);
  }
  if (input.q) {
    where.push("(o.ref LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')");
    const t = like(input.q.slice(0, 80));
    args.push(t, t, t);
  }
  const items = await all<{ id: string; ref: string; status: string; payment_status: string; total_pence: number; slot_date: string; slot_start_min: number; slot_end_min: number; customer: string; branch: string; driver: string | null; created_at: number }>(
    ctx.db,
    `SELECT o.id, o.ref, o.status, o.payment_status, o.total_pence, o.slot_date, o.slot_start_min, o.slot_end_min, u.name AS customer, b.name AS branch, d.legal_name AS driver, o.created_at
     FROM orders o JOIN users u ON u.id = o.customer_id JOIN branches b ON b.id = o.branch_id LEFT JOIN driver_profiles d ON d.user_id = o.driver_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY o.created_at DESC LIMIT ? OFFSET ?`,
    ...args, pg.limit + 1, pg.offset);
  return { items: items.slice(0, pg.limit), page: pg.page, hasMore: items.length > pg.limit };
}

export async function eligibleDrivers(ctx: Ctx) {
  requireCap(ctx, "orders.view");
  return all<{ user_id: string; legal_name: string; available: number; is_staff_shopper: number; active_orders: number }>(
    ctx.db,
    `SELECT d.user_id, d.legal_name, d.available, d.is_staff_shopper, (SELECT COUNT(*) FROM orders o WHERE o.driver_id = d.user_id AND o.status IN ('assigned','shopping','awaiting_substitution','purchased','en_route')) AS active_orders
     FROM driver_profiles d JOIN users u ON u.id = d.user_id WHERE ${DRIVER_ELIGIBLE} ORDER BY d.is_staff_shopper DESC, d.legal_name LIMIT 200`,
    ctx.now);
}

