import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { financeExceptions } from "../app/.server/admin";
import { handleApi } from "../app/.server/api";
import { expireStaleOrders, getOrder, driverWorkspace } from "../app/.server/orders";
import { checkoutQuote, getBranch, getCart, listStores } from "../app/.server/retail";
import { stripeDouble } from "./stripe-double";
import { type Client, ORIGIN, addAddress, completeCheckout, publishPolicies, row, rows, setSetting, signUp, staff, uniq } from "./helpers";

let admin: Client;
let grocery: { branchId: string; slug: string };
let general: { branchId: string; slug: string };
const today = () => new Date().toISOString().slice(0, 10);
const allDay = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, { open: "00:00", close: "24:00" }]));

async function store(kind: "grocery" | "general") {
  const retailer = await admin.must("admin.retailer.save", { name: `Test ${kind} ${uniq()}`, kind, active: true });
  const branch = await admin.must("admin.branch.save", { retailer_id: retailer.id, name: `Dagenham ${uniq()}`, address: "1 High Road, Dagenham", postcode: "RM9 5XX", hours: allDay, hours_source: "Checked in store", published: true, checkout_enabled: true });
  return { branchId: branch.id as string, slug: (await row("SELECT slug FROM branches WHERE id = ?", branch.id))!.slug as string };
}
/** Create a published product and return its (single) variant id. */
async function product(branchId: string, name: string, cost: string, extra: Record<string, unknown> = {}) {
  const p = await admin.must("admin.product.save", { branch_id: branchId, name: `${name} ${uniq()}`, source: "Shelf price checked in store", checked_on: today(), orderable: true, publish: true, variants: [{ label: "", unit: "each", cost_gbp: cost, availability: "in_stock", active: true }], ...extra });
  return (await row("SELECT id FROM variants WHERE product_id = ?", p.id))!.id as string;
}
async function shopper(name = "Dee Driver") {
  const d = await signUp(name);
  await d.must("driver.apply", { legal_name: name, phone: "07700 900777", base_postcode: "RM9 5XX", vehicle: "Car" });
  await admin.must("admin.driver.review", { user_id: d.userId, action: "approve", reason: "Right to work and licence checked" });
  await d.must("driver.available", { available: true });
  return d;
}
/** A customer with a basket, ready to check out. */
async function basket(branchId: string, items: [string, number][], postcode = "RM9 5XX") {
  const customer = await signUp("Sam Shopper");
  const addressId = await addAddress(customer, postcode);
  for (const [variant_id, qty] of items) await customer.must("cart.set", { variant_id, qty });
  const quote = await checkoutQuote(await customer.ctx(), branchId);
  return { customer, addressId, quote };
}
const slotOf = (quote: Awaited<ReturnType<typeof checkoutQuote>>, slotId?: string) => {
  const s = quote.slots.find((x) => !slotId || x.slot_id === slotId)!;
  return `${s.date}|${s.slot_id}`;
};
async function placed(branchId: string, items: [string, number][], pref: "ask" | "refund" = "ask") {
  const b = await basket(branchId, items);
  const res = await b.customer.must("order.place", { branch_id: branchId, address_id: b.addressId, slot: slotOf(b.quote), substitution_pref: pref, consent: true, expected_total_pence: b.quote.totalPence });
  const session = await completeCheckout(res.url);
  return { ...b, id: res.id as string, session };
}
async function shopping(branchId: string, items: [string, number][], pref: "ask" | "refund" = "ask") {
  const o = await placed(branchId, items, pref);
  const driver = await shopper();
  await driver.must("driver.accept", { order_id: o.id });
  await driver.must("driver.start", { order_id: o.id });
  const lines = await rows<{ id: string; variant_id: string }>("SELECT id, variant_id FROM order_items WHERE order_id = ? ORDER BY rowid", o.id);
  return { ...o, driver, itemIds: items.map(([v]) => lines.find((l) => l.variant_id === v)!.id) };
}
const order = (id: string) => row("SELECT status, payment_status, items_pence, fee_pence, total_pence, paid_pence, refunded_pence FROM orders WHERE id = ?", id);

beforeAll(async () => {
  admin = await staff("admin");
  grocery = await store("grocery");
  general = await store("general");
});

describe("launch gates and configuration", () => {
  it("keeps checkout closed, truthfully, until every prerequisite is in place", async () => {
    const milk = await product(grocery.branchId, "Milk", "1.25");
    const { customer, addressId, quote } = await basket(grocery.branchId, [[milk, 2]]);
    expect(quote.open).toBe(false);
    expect(quote.blockers).toEqual([]); // customers are not shown internal configuration detail
    expect(quote.slots).toEqual([]);
    const attempt = await customer.call("order.place", { branch_id: grocery.branchId, address_id: addressId, slot: "2027-01-01|slot", substitution_pref: "ask", consent: true, expected_total_pence: 799 });
    expect(attempt.status).toBe(503);
    expect((await checkoutQuote(await admin.ctx(), grocery.branchId)).blockers.length).toBeGreaterThan(3); // staff see exactly what is missing

    expect((await admin.call("admin.setting.update", { key: "gate_terms", value: true, reason: "no document yet" })).status).toBe(400); // the terms must actually be published first
    await publishPolicies(admin);
    expect((await admin.call("admin.policy.save", { slug: "terms", body: "x", published: true })).ok).toBe(true);
    for (const g of ["gate_terms", "gate_privacy", "gate_consumer", "gate_insurance", "gate_tax", "gate_retail_model"]) await setSetting(admin, g, true);
    expect((await admin.call("admin.policy.save", { slug: "terms", body: "x", published: false })).status).toBe(400); // can't pull a document a confirmed gate relies on
    const early = await admin.call("admin.setting.update", { key: "retail_live", value: true, reason: "too early" });
    expect(early.status).toBe(400);
    expect(early.error?.message).toContain("coverage");
    expect((await admin.call("admin.coverage.save", { outwards: "DAGENHAM" })).status).toBe(400);
    await admin.must("admin.coverage.save", { outwards: "RM8, RM9, RM10, IG11", note: "About 30 minutes' drive from Dagenham" });
    expect((await admin.call("admin.slot.save", { weekdays: [1], start: "20:00", end: "18:00", capacity: 5, active: true })).status).toBe(400);
    await admin.must("admin.slot.save", { weekdays: [0, 1, 2, 3, 4, 5, 6], start: "18:00", end: "20:00", capacity: 200, active: true });
    await setSetting(admin, "retail_live", true);

    const open = await checkoutQuote(await customer.ctx(), grocery.branchId);
    expect(open).toMatchObject({ open: true, itemsPence: 300, feePence: 499, totalPence: 799 });
    expect(open.slots.length).toBeGreaterThan(0);
  });

  it("general retail stays blocked until its fee is confirmed", async () => {
    const kettle = await product(general.branchId, "Kettle", "50");
    const { customer, addressId, quote } = await basket(general.branchId, [[kettle, 1]]);
    expect(quote).toMatchObject({ open: false, feePence: null, totalPence: null, itemsPence: 5800 });
    const res = await customer.call("order.place", { branch_id: general.branchId, address_id: addressId, slot: "x|y", substitution_pref: "ask", consent: true, expected_total_pence: 5800 });
    expect(res.status).toBe(503);
    await admin.must("admin.setting.update", { key: "general_fee_pence", value_gbp: "7.50", reason: "Founder confirmed the general retail fee" });
    const ready = await checkoutQuote(await customer.ctx(), general.branchId);
    expect(ready).toMatchObject({ open: true, itemsPence: 5800, feePence: 750, totalPence: 6550 });
    const two = await basket(general.branchId, [[kettle, 2]]);
    expect(two.quote.itemsPence).toBe(11600); // tiers apply per unit, never to the basket subtotal
  });

  it("only publishes catalogue entries with a verified source, and never age-restricted items", async () => {
    const base = { branch_id: grocery.branchId, name: `Tea ${uniq()}`, orderable: true, variants: [{ label: "80 bags", cost_gbp: "2.50", active: true }] };
    expect((await admin.call("admin.product.save", { ...base, publish: true })).status).toBe(400); // no source / checked date
    expect((await admin.call("admin.product.save", { ...base, publish: true, source: "Shelf", checked_on: today(), age_restricted: true })).status).toBe(400);
    expect((await admin.call("admin.product.save", { ...base, publish: true, source: "Shelf", checked_on: "2999-01-01" })).status).toBe(400);
    const draft = await admin.must("admin.product.save", { ...base, publish: false });
    const customer = await signUp();
    const listing = await getBranch(await customer.ctx(), grocery.slug, {});
    expect(listing!.products.map((p) => p.id)).not.toContain(draft.id);
    const variant = (await row("SELECT id FROM variants WHERE product_id = ?", draft.id))!.id;
    expect((await customer.call("cart.set", { variant_id: variant, qty: 1 })).status).toBe(400); // drafts cannot be bought
    const support = await staff("support");
    expect((await support.call("admin.product.save", { ...base, publish: false })).status).toBe(403);
    expect((await customer.call("admin.branch.save", { retailer_id: "x", name: "y", address: "z", postcode: "RM9 5XX" })).status).toBe(403);
    const unverified = await admin.call("admin.branch.save", { retailer_id: (await row("SELECT retailer_id FROM branches WHERE id = ?", grocery.branchId))!.retailer_id, name: "Unverified", address: "2 Road", postcode: "RM9 5XX", published: true });
    expect(unverified.status).toBe(400); // opening hours must be recorded with their source
  });

  it("imports a CSV with a dry run, clear row errors and drafts on commit", async () => {
    const csv = [
      "name,brand,category,description,variant,unit,price,availability,source,checked,orderable,age_restricted",
      `Baked beans,Brand A,,In tomato sauce,415g,tin,0.95,in_stock,Shelf label,${today()},yes,no`,
      `Baked beans,Brand A,,In tomato sauce,4 x 415g,pack,3.20,in_stock,Shelf label,${today()},yes,no`,
      `"Bread, sliced",,,,800g,loaf,1.35,,Shelf label,${today()},,`,
      `Mystery,,,,,,abc,,Shelf label,${today()},,`,
      `No source,,,,,,1.00,,,${today()},,`,
    ].join("\n");
    const dry = await admin.must("admin.product.import", { branch_id: grocery.branchId, csv, commit: false });
    expect(dry).toMatchObject({ rows: 5, validRows: 3, products: 2, errorCount: 2, committed: false });
    expect(dry.errors.map((e: { line: number }) => e.line)).toEqual([5, 6]);
    expect((await row("SELECT COUNT(*) AS n FROM products WHERE branch_id = ? AND name = 'Baked beans'", grocery.branchId))!.n).toBe(0);
    const done = await admin.must("admin.product.import", { branch_id: grocery.branchId, csv, commit: true });
    expect(done).toMatchObject({ committed: true, created: 2, updated: 0 });
    expect(await rows("SELECT v.label, v.cost_pence, p.status FROM variants v JOIN products p ON p.id = v.product_id WHERE p.branch_id = ? AND p.name = 'Baked beans' ORDER BY v.cost_pence", grocery.branchId))
      .toEqual([{ label: "415g", cost_pence: 95, status: "draft" }, { label: "4 x 415g", cost_pence: 320, status: "draft" }]);
    const again = await admin.must("admin.product.import", { branch_id: grocery.branchId, csv, commit: true });
    expect(again).toMatchObject({ created: 0, updated: 2 }); // re-importing updates, never duplicates
    expect((await admin.call("admin.product.import", { branch_id: grocery.branchId, csv: "title,cost\nx,1", commit: true })).status).toBe(400);
    const exported = await admin.get(`/api/export/products/${grocery.branchId}.csv`);
    expect(exported.status).toBe(200);
    expect(await exported.text()).toContain('"Bread, sliced"');
    expect((await (await signUp()).get(`/api/export/products/${grocery.branchId}.csv`)).status).toBe(403);
  });

  it("lists only published branches of active retailers, with no invented stores", async () => {
    const customer = await signUp();
    const stores = await listStores(await customer.ctx());
    const names = JSON.stringify(stores);
    expect(names).toContain(grocery.slug);
    expect(await rows("SELECT 1 AS x FROM branches WHERE id NOT IN (?, ?)", grocery.branchId, general.branchId)).toHaveLength(0); // the taxonomy seeds no branches
    expect((await row("SELECT COUNT(*) AS n FROM retailers WHERE active = 1 AND name NOT LIKE 'Test %'"))!.n).toBe(0); // seeded retailer names are inactive until staff verify them
  });
});

describe("grocery order, end to end", () => {
  it("£25 of shopping costs £34.99; prices are computed on the server", async () => {
    const hamper = await product(grocery.branchId, "Hamper", "25");
    const { customer, addressId, quote } = await basket(grocery.branchId, [[hamper, 1]]);
    expect(quote).toMatchObject({ itemsPence: 3000, feePence: 499, totalPence: 3499 });
    const place = (extra: Record<string, unknown>) => customer.call("order.place", { branch_id: grocery.branchId, address_id: addressId, slot: slotOf(quote), substitution_pref: "ask", consent: true, expected_total_pence: 3499, ...extra });
    expect((await place({ consent: false })).status).toBe(400);
    expect((await place({ expected_total_pence: 100 })).status).toBe(409); // a tampered or stale total is refused, never honoured
    expect((await place({ slot: "2020-01-01|nope" })).status).toBe(409);
    const stranger = await signUp();
    expect((await place({ address_id: await addAddress(stranger) })).status).toBe(400); // someone else's address
    const res = await place({});
    expect(res.ok).toBe(true);
    expect(stripeDouble.sessions.get(res.data.url.split("/").pop())!.amount_total).toBe(3499);
    expect(await order(res.data.id)).toMatchObject({ status: "pending_payment", payment_status: "unpaid", total_pence: 3499, paid_pence: 0 });
    expect((await getCart(await customer.ctx())).baskets).toHaveLength(1); // the basket survives until payment succeeds
    await completeCheckout(res.data.url);
    expect(await order(res.data.id)).toMatchObject({ status: "placed", payment_status: "paid", paid_pence: 3499 });
    expect((await getCart(await customer.ctx())).baskets).toHaveLength(0);
  });

  it("a £50 basket costs £64.99 and runs from shopping to delivery with a full audit trail", async () => {
    const a = await product(grocery.branchId, "Weekly shop A", "30");
    const b = await product(grocery.branchId, "Weekly shop B", "10");
    const o = await placed(grocery.branchId, [[a, 1], [b, 2]]);
    expect(await order(o.id)).toMatchObject({ items_pence: 6000, fee_pence: 499, total_pence: 6499 });

    const driver = await shopper();
    const outsider = await signUp();
    await expect(getOrder(await outsider.ctx(), o.id)).rejects.toMatchObject({ status: 404 });
    const preview = await getOrder(await driver.ctx(), o.id);
    expect(preview.viewer).toBe("prospect");
    expect(preview.order.address).toBeNull(); // the address is revealed only to the assigned shopper
    const workspace = await driverWorkspace(await driver.ctx());
    expect("queue" in workspace ? workspace.queue.map((q) => q.id) : []).toContain(o.id);
    expect((await driver.call("driver.start", { order_id: o.id })).status).toBe(404); // not theirs yet
    await driver.must("driver.accept", { order_id: o.id });
    expect((await getOrder(await driver.ctx(), o.id)).order.address?.line1).toBe("1 Test Street");
    expect((await driver.call("driver.purchased", { order_id: o.id, receipt_gbp: "50" })).status).toBe(409); // shopping hasn't started
    await driver.must("driver.start", { order_id: o.id });
    expect((await o.customer.call("order.cancel", { order_id: o.id, reason: "Changed my mind" })).status).toBe(409); // too late to self-cancel
    const items = await rows<{ id: string }>("SELECT id FROM order_items WHERE order_id = ? ORDER BY rowid", o.id);
    expect((await driver.call("driver.purchased", { order_id: o.id, receipt_gbp: "50" })).status).toBe(409); // every item must be dealt with
    for (const i of items) await driver.must("driver.itemFound", { item_id: i.id });
    expect((await driver.call("driver.purchased", { order_id: o.id })).status).toBe(400); // the till total is required
    await driver.must("driver.purchased", { order_id: o.id, receipt_gbp: "50.00" });
    expect((await driver.call("driver.delivered", { order_id: o.id, note: "Handed over" })).status).toBe(409); // not on the way yet
    await driver.must("driver.enRoute", { order_id: o.id });
    await driver.must("location.update", { type: "order", id: o.id, lat: 51.54, lng: 0.13, accuracy: 12 });
    const where = await (await o.customer.get(`/api/location?type=order&id=${o.id}`)).json() as { data: { location: { lat: number } | null } };
    expect(where.data.location?.lat).toBe(51.54);
    expect((await outsider.get(`/api/location?type=order&id=${o.id}`)).status).toBe(404);
    expect((await outsider.call("location.update", { type: "order", id: o.id, lat: 1, lng: 1 })).status).toBe(404);
    expect((await driver.call("driver.delivered", { order_id: o.id })).status).toBe(400); // proof or a note is required
    await driver.must("driver.delivered", { order_id: o.id, note: "Handed to the customer at the door" });
    expect(await order(o.id)).toMatchObject({ status: "delivered", total_pence: 6499, paid_pence: 6499, refunded_pence: 0 });
    expect(await row("SELECT 1 AS x FROM locations WHERE entity_id = ?", o.id)).toBeNull(); // live location is deleted on delivery

    const ledger = Object.fromEntries((await rows<{ type: string; amount_pence: number }>("SELECT type, amount_pence FROM ledger WHERE entity_id = ?", o.id)).map((l) => [l.type, l.amount_pence]));
    expect(ledger).toEqual({ payment: 6499, retail_margin: 1000, retail_fee: 499, receipt_cost: -5000 });
    // Driver pay is not configured, so no fee is invented; the real receipt is owed back to the driver.
    expect(await rows("SELECT type, amount_pence, status FROM driver_earnings WHERE order_id = ?", o.id)).toEqual([{ type: "reimbursement", amount_pence: 5000, status: "recorded" }]);
    const timeline = (await getOrder(await o.customer.ctx(), o.id)).events.map((e) => e.type);
    expect(timeline).toEqual(expect.arrayContaining(["created", "payment_received", "purchased", "delivered"]));
    const customerView = await getOrder(await o.customer.ctx(), o.id);
    expect(customerView.order.receipt_pence).toBeNull(); // store cost is internal
    expect(customerView.items.every((i) => i.unit_cost_pence === null)).toBe(true);
  });

  it("customers can cancel before shopping starts and are refunded in full", async () => {
    const tea = await product(grocery.branchId, "Tea", "4");
    const o = await placed(grocery.branchId, [[tea, 1]]);
    const stranger = await signUp();
    expect((await stranger.call("order.cancel", { order_id: o.id, reason: "mischief" })).status).toBe(404);
    await o.customer.must("order.cancel", { order_id: o.id, reason: "Ordered by mistake" });
    expect(await order(o.id)).toMatchObject({ status: "cancelled", payment_status: "refunded", refunded_pence: 979 });
    expect(stripeDouble.intents.get(o.session.payment_intent!)!.refunded).toBe(979);
    expect((await (await shopper()).call("driver.accept", { order_id: o.id })).status).toBe(409);
  });

  it("an abandoned checkout never becomes an order and frees its delivery window", async () => {
    const jam = await product(grocery.branchId, "Jam", "2");
    const { customer, addressId, quote } = await basket(grocery.branchId, [[jam, 1]]);
    const res = await customer.must("order.place", { branch_id: grocery.branchId, address_id: addressId, slot: slotOf(quote), substitution_pref: "ask", consent: true, expected_total_pence: quote.totalPence });
    expect((await (await shopper()).call("driver.accept", { order_id: res.id })).status).toBe(409); // unpaid orders are never worked
    await row("UPDATE orders SET created_at = ? WHERE id = ? RETURNING id", Date.now() - 46 * 60_000, res.id);
    await expireStaleOrders(await admin.ctx());
    expect((await order(res.id))!.status).toBe("cancelled");
    // A payment that still arrives afterwards is returned automatically rather than kept.
    await completeCheckout(res.url);
    expect(await order(res.id)).toMatchObject({ status: "cancelled", refunded_pence: 739 });
  });
});

describe("assignment, capacity and coverage", () => {
  it("when two shoppers accept the same order, exactly one gets it", async () => {
    const eggs = await product(grocery.branchId, "Eggs", "3");
    const o = await placed(grocery.branchId, [[eggs, 1]]);
    const [d1, d2] = [await shopper("Driver One"), await shopper("Driver Two")];
    const results = await Promise.all([d1, d2].map((d) => d.call("driver.accept", { order_id: o.id })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results[0].ok ? d1 : d2;
    expect((await row("SELECT driver_id FROM orders WHERE id = ?", o.id))!.driver_id).toBe(winner.userId);
  });

  it("staff can offer, unassign and reassign; unapproved or unavailable people get nothing", async () => {
    const rice = await product(grocery.branchId, "Rice", "5");
    const o = await placed(grocery.branchId, [[rice, 1]]);
    const applicant = await signUp("Pending Person");
    await applicant.must("driver.apply", { legal_name: "Pending Person", phone: "07700 900555", base_postcode: "RM9 5XX" });
    expect((await applicant.call("driver.accept", { order_id: o.id })).status).toBe(403);
    const ops = await staff("operations");
    expect((await ops.call("admin.order.offer", { order_id: o.id, driver_id: applicant.userId })).status).toBe(400);
    const resting = await shopper("Resting Driver");
    await resting.must("driver.available", { available: false });
    expect((await resting.call("driver.accept", { order_id: o.id })).status).toBe(409); // unavailable shoppers cannot take queue work
    await ops.must("admin.order.offer", { order_id: o.id, driver_id: resting.userId, reason: "Nearest to the store" });
    await resting.must("driver.accept", { order_id: o.id }); // a direct offer can be accepted
    await resting.must("driver.start", { order_id: o.id });
    await ops.must("admin.order.unassign", { order_id: o.id, reason: "Vehicle breakdown" });
    expect((await row("SELECT status, driver_id FROM orders WHERE id = ?", o.id))).toEqual({ status: "placed", driver_id: null });
    expect((await resting.call("driver.itemFound", { item_id: (await row("SELECT id FROM order_items WHERE order_id = ?", o.id))!.id })).status).toBe(404);
    await admin.must("admin.driver.review", { user_id: resting.userId, action: "suspend", reason: "Complaint" });
    expect((await resting.call("driver.accept", { order_id: o.id })).status).toBe(403);
    expect((await row("SELECT COUNT(*) AS n FROM audit_log WHERE entity_id = ? AND action LIKE 'order.%'", o.id))!.n).toBeGreaterThanOrEqual(2);
  });

  it("a delivery window cannot be oversold", async () => {
    await admin.must("admin.slot.save", { weekdays: [0, 1, 2, 3, 4, 5, 6], start: "20:00", end: "21:00", capacity: 1, active: true });
    const slotId = (await row("SELECT id FROM delivery_slots WHERE start_min = 1200 LIMIT 1"))!.id as string;
    const salt = await product(grocery.branchId, "Salt", "1");
    const a = await basket(grocery.branchId, [[salt, 1]]);
    const b = await basket(grocery.branchId, [[salt, 1]]);
    const slot = slotOf(a.quote, slotId);
    const place = (x: typeof a) => x.customer.call("order.place", { branch_id: grocery.branchId, address_id: x.addressId, slot, substitution_pref: "refund", consent: true, expected_total_pence: x.quote.totalPence });
    const results = await Promise.all([place(a), place(b)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const after = await checkoutQuote(await b.customer.ctx(), grocery.branchId);
    expect(after.slots.some((s) => `${s.date}|${s.slot_id}` === slot)).toBe(false);
  });

  it("refuses addresses outside the delivery area and baskets under a configured minimum", async () => {
    const soap = await product(grocery.branchId, "Soap", "2");
    const far = await basket(grocery.branchId, [[soap, 1]], "EH1 1AA");
    const res = await far.customer.call("order.place", { branch_id: grocery.branchId, address_id: far.addressId, slot: slotOf(far.quote), substitution_pref: "ask", consent: true, expected_total_pence: far.quote.totalPence });
    expect(res.status).toBe(400);
    expect(res.error?.message).toContain("EH1");
    await admin.must("admin.setting.update", { key: "grocery_min_pence", value_gbp: "15", reason: "Founder set a minimum basket" });
    const small = await basket(grocery.branchId, [[soap, 1]]);
    expect(small.quote.belowMinimum).toBe(true);
    expect((await small.customer.call("order.place", { branch_id: grocery.branchId, address_id: small.addressId, slot: slotOf(small.quote), substitution_pref: "ask", consent: true, expected_total_pence: small.quote.totalPence })).status).toBe(400);
    await admin.must("admin.setting.update", { key: "grocery_min_pence", unset: true, reason: "Minimum removed" });
    expect((await checkoutQuote(await small.customer.ctx(), grocery.branchId)).belowMinimum).toBe(false);
  });

  it("one checkout covers one branch; other baskets are untouched", async () => {
    const apple = await product(grocery.branchId, "Apples", "2");
    const lamp = await product(general.branchId, "Lamp", "20");
    const customer = await signUp();
    const addressId = await addAddress(customer);
    await customer.must("cart.set", { variant_id: apple, qty: 3 });
    await customer.must("cart.set", { variant_id: lamp, qty: 1 });
    expect((await customer.call("cart.set", { variant_id: apple, qty: 100 })).status).toBe(422);
    const cart = await getCart(await customer.ctx());
    expect(cart.baskets).toHaveLength(2);
    const quote = await checkoutQuote(await customer.ctx(), grocery.branchId);
    expect(quote.itemsPence).toBe(720);
    const res = await customer.must("order.place", { branch_id: grocery.branchId, address_id: addressId, slot: slotOf(quote), substitution_pref: "ask", consent: true, expected_total_pence: quote.totalPence });
    await completeCheckout(res.url);
    expect(await rows("SELECT name FROM order_items WHERE order_id = ?", res.id)).toHaveLength(1);
    const left = await getCart(await customer.ctx());
    expect(left.baskets).toHaveLength(1);
    expect(left.baskets[0].branch_id).toBe(general.branchId);
  });
});

describe("substitutions and unavailable items", () => {
  it("a cheaper replacement needs approval, then the difference is refunded at the till", async () => {
    const butter = await product(grocery.branchId, "Butter", "5");
    const o = await shopping(grocery.branchId, [[butter, 2]]); // 2 × £6.00 + £4.99 = £16.99
    expect((await order(o.id))!.total_pence).toBe(1699);
    const sub = await o.driver.must("driver.substitute", { item_id: o.itemIds[0], name: "Own-brand butter", variant_label: "250g", qty: 2, unit_cost_gbp: "4.00", note: "Same size" });
    expect((await order(o.id))!.status).toBe("awaiting_substitution");
    expect((await o.driver.call("driver.purchased", { order_id: o.id, receipt_gbp: "8" })).status).toBe(409); // must wait for the customer
    expect((await o.driver.call("order.substitution", { substitution_id: sub.id, approve: true })).status).toBe(404); // only the customer decides
    const decision = await o.customer.must("order.substitution", { substitution_id: sub.id, approve: true });
    expect(decision.url).toBeNull(); // cheaper: nothing more to pay
    expect(await order(o.id)).toMatchObject({ status: "shopping", items_pence: 960, total_pence: 1459 });
    expect((await o.customer.call("order.substitution", { substitution_id: sub.id, approve: false })).status).toBe(409); // already decided
    const before = stripeDouble.refunds.length;
    await o.driver.must("driver.purchased", { order_id: o.id, receipt_gbp: "8.00" });
    expect(stripeDouble.refunds.slice(before).map((r) => r.amount)).toEqual([240]);
    expect(await order(o.id)).toMatchObject({ status: "purchased", paid_pence: 1699, refunded_pence: 240, payment_status: "partially_refunded" });
    expect(await row("SELECT name, status, ordered_name FROM order_items WHERE id = ?", o.itemIds[0])).toMatchObject({ name: "Own-brand butter", status: "substituted" });
  });

  it("a dearer replacement is only bought after the customer pays the difference", async () => {
    const coffee = await product(grocery.branchId, "Coffee", "5");
    const o = await shopping(grocery.branchId, [[coffee, 1]]); // £6.00 + £4.99
    const sub = await o.driver.must("driver.substitute", { item_id: o.itemIds[0], name: "Premium coffee", qty: 1, unit_cost_gbp: "7.50" });
    const decision = await o.customer.must("order.substitution", { substitution_id: sub.id, approve: true });
    expect(decision.url).toBeTruthy();
    expect(stripeDouble.sessions.get(decision.url.split("/").pop())!.amount_total).toBe(300); // £9.00 − £6.00
    expect((await row("SELECT status FROM substitutions WHERE id = ?", sub.id))!.status).toBe("proposed"); // not applied until paid
    expect((await o.driver.call("driver.purchased", { order_id: o.id, receipt_gbp: "7.50" })).status).toBe(409);
    await completeCheckout(decision.url);
    expect(await order(o.id)).toMatchObject({ status: "shopping", items_pence: 900, total_pence: 1399, paid_pence: 1399 });
    await o.driver.must("driver.purchased", { order_id: o.id, receipt_gbp: "7.50" });
    expect((await order(o.id))!.refunded_pence).toBe(0);
  });

  it("a rejected or unanswered suggestion removes the item and refunds it", async () => {
    const jam = await product(grocery.branchId, "Marmalade", "2.50");
    const bread = await product(grocery.branchId, "Bread", "1.50");
    const o = await shopping(grocery.branchId, [[jam, 1], [bread, 1]]); // £3.00 + £1.80 + £4.99 = £9.79
    const s1 = await o.driver.must("driver.substitute", { item_id: o.itemIds[0], name: "Lemon curd", qty: 1, unit_cost_gbp: "2.50" });
    await o.customer.must("order.substitution", { substitution_id: s1.id, approve: false });
    expect(await order(o.id)).toMatchObject({ status: "shopping", items_pence: 180, total_pence: 679 });
    const s2 = await o.driver.must("driver.substitute", { item_id: o.itemIds[1], name: "Seeded loaf", qty: 1, unit_cost_gbp: "1.50" });
    await row("UPDATE substitutions SET expires_at = ? WHERE id = ? RETURNING id", Date.now() - 1000, s2.id);
    expect((await o.customer.call("order.substitution", { substitution_id: s2.id, approve: true })).status).toBe(409); // too late
    await expireStaleOrders(await admin.ctx());
    expect((await row("SELECT status FROM substitutions WHERE id = ?", s2.id))!.status).toBe("expired");
    // Nothing left to buy: the order is cancelled and refunded in full, delivery fee included.
    const done = await o.driver.must("driver.purchased", { order_id: o.id });
    expect(done.cancelled).toBe(true);
    expect(await order(o.id)).toMatchObject({ status: "cancelled", refunded_pence: 979, payment_status: "refunded" });
  });

  it("'refund, don't replace' is respected, and shelf-price rises need consent", async () => {
    const oil = await product(grocery.branchId, "Olive oil", "6");
    const pasta = await product(grocery.branchId, "Pasta", "1");
    const o = await shopping(grocery.branchId, [[oil, 1], [pasta, 2]], "refund"); // £7.20 + £2.40 + £4.99 = £14.59
    expect((await o.driver.call("driver.substitute", { item_id: o.itemIds[0], name: "Sunflower oil", qty: 1, unit_cost_gbp: "3" })).status).toBe(400);
    await o.driver.must("driver.itemUnavailable", { item_id: o.itemIds[0] });
    const rise = await o.driver.must("driver.itemFound", { item_id: o.itemIds[1], unit_cost_gbp: "1.20" });
    expect(rise.approvalRequired).toBe(true); // never silently charged more
    const sub = (await row("SELECT id, kind FROM substitutions WHERE order_item_id = ? AND status = 'proposed'", o.itemIds[1]))!;
    expect(sub.kind).toBe("price_change");
    await o.customer.must("order.substitution", { substitution_id: sub.id, approve: false });
    const done = await o.driver.must("driver.purchased", { order_id: o.id });
    expect(done.cancelled).toBe(true);
    expect((await order(o.id))!.refunded_pence).toBe(1459);
  });

  it("a lower shelf price is passed on to the customer", async () => {
    const cheese = await product(grocery.branchId, "Cheese", "4");
    const o = await shopping(grocery.branchId, [[cheese, 1]]); // £4.80 + £4.99
    const found = await o.driver.must("driver.itemFound", { item_id: o.itemIds[0], unit_cost_gbp: "3.00" });
    expect(found.approvalRequired).toBe(false);
    await o.driver.must("driver.purchased", { order_id: o.id, receipt_gbp: "3.00" });
    expect(await order(o.id)).toMatchObject({ items_pence: 360, total_pence: 859, refunded_pence: 120 });
  });
});

describe("retail refunds and settlements", () => {
  it("admin refunds on orders are idempotent and bounded; driver settlements are recorded manually", async () => {
    const wine = await product(grocery.branchId, "Juice", "10");
    const o = await shopping(grocery.branchId, [[wine, 1]]); // £12.00 + £4.99
    await o.driver.must("driver.itemFound", { item_id: o.itemIds[0] });
    await o.driver.must("driver.purchased", { order_id: o.id, receipt_gbp: "10" });
    await o.driver.must("driver.enRoute", { order_id: o.id });
    await o.driver.must("driver.delivered", { order_id: o.id, note: "Left with neighbour at no. 3 as instructed" });
    const refund = { entity_type: "order", entity_id: o.id, amount_gbp: "4.99", reason: "Late delivery — fee refunded", idem_key: uniq("r") };
    const ops = await staff("operations");
    expect((await ops.call("admin.refund", refund)).status).toBe(403);
    await admin.must("admin.refund", refund);
    expect((await admin.must("admin.refund", refund)).duplicate).toBe(true);
    expect(await order(o.id)).toMatchObject({ total_pence: 1200, refunded_pence: 499, payment_status: "partially_refunded" });
    expect((await admin.call("admin.refund", { ...refund, amount_gbp: "20", idem_key: uniq("r") })).status).toBe(400);

    const earning = (await row("SELECT id, amount_pence FROM driver_earnings WHERE order_id = ? AND type = 'reimbursement'", o.id))!;
    expect(earning.amount_pence).toBe(1000);
    expect((await ops.call("admin.driver.settle", { earning_id: earning.id, reference: "BACS 123" })).status).toBe(403);
    expect((await admin.call("admin.driver.settle", { earning_id: earning.id, reference: "too early" })).status).toBe(400); // compensation model not configured yet
    expect((await admin.call("admin.setting.update", { key: "driver_settlement_enabled", value: true, reason: "x" })).status).toBe(400);
    await admin.must("admin.setting.update", { key: "driver_fee_pence", value_gbp: "6.00", reason: "Founder confirmed driver pay" });
    await setSetting(admin, "driver_settlement_enabled", true);
    await admin.must("admin.driver.settle", { earning_id: earning.id, reference: "Bank transfer ref 123" });
    expect((await admin.call("admin.driver.settle", { earning_id: earning.id, reference: "again" })).status).toBe(409);
    expect((await row("SELECT status = 'settled' AS settled, settlement_ref FROM driver_earnings WHERE id = ?", earning.id))).toEqual({ settled: 1, settlement_ref: "Bank transfer ref 123" });
  });

  it("pausing shopping stops new orders immediately", async () => {
    const mint = await product(grocery.branchId, "Mints", "1");
    const b = await basket(grocery.branchId, [[mint, 1]]);
    await setSetting(admin, "retail_paused", true);
    expect((await b.customer.call("order.place", { branch_id: grocery.branchId, address_id: b.addressId, slot: slotOf(b.quote), substitution_pref: "ask", consent: true, expected_total_pence: b.quote.totalPence })).status).toBe(503);
    await setSetting(admin, "retail_paused", false);
    expect((await b.customer.call("order.place", { branch_id: grocery.branchId, address_id: b.addressId, slot: slotOf(b.quote), substitution_pref: "ask", consent: true, expected_total_pence: b.quote.totalPence })).ok).toBe(true);
  });
});

describe("regressions", () => {
  it("cancelling after the shopping is bought refunds the customer and still records the real cost", async () => {
    const rice = await product(grocery.branchId, "Rice", "10");
    const o = await shopping(grocery.branchId, [[rice, 2]]);
    for (const itemId of o.itemIds) await o.driver.must("driver.itemFound", { item_id: itemId });
    await o.driver.must("driver.purchased", { order_id: o.id, receipt_gbp: "20.00" });
    await admin.must("admin.order.cancel", { order_id: o.id, reason: "Customer unreachable at the address" });
    expect(await order(o.id)).toMatchObject({ status: "cancelled", payment_status: "refunded", refunded_pence: 2899 });
    const ledger = Object.fromEntries((await rows<{ type: string; amount_pence: number }>("SELECT type, amount_pence FROM ledger WHERE entity_id = ?", o.id)).map((l) => [l.type, l.amount_pence]));
    expect(ledger).toEqual({ payment: 2899, refund: -2899, receipt_cost: -2000 });
    // The shopper paid at the till, so they are owed the receipt; no delivery fee is recorded for an undelivered order.
    expect(await rows("SELECT type, amount_pence, status FROM driver_earnings WHERE order_id = ?", o.id)).toEqual([{ type: "reimbursement", amount_pence: 2000, status: "recorded" }]);
  });

  it("a shopper whose checks have lapsed keeps their history and earnings but is offered nothing new", async () => {
    const oats = await product(grocery.branchId, "Oats", "2");
    const o = await shopping(grocery.branchId, [[oats, 1]]);
    for (const itemId of o.itemIds) await o.driver.must("driver.itemFound", { item_id: itemId });
    await o.driver.must("driver.purchased", { order_id: o.id, receipt_gbp: "2.00" });
    await o.driver.must("driver.enRoute", { order_id: o.id });
    await o.driver.must("driver.delivered", { order_id: o.id, note: "Handed over" });
    const waiting = await placed(grocery.branchId, [[oats, 1]]);
    await env.DB.prepare("UPDATE driver_profiles SET checks_expire_at = ? WHERE user_id = ?").bind(Date.now() - 1000, o.driver.userId).run();
    const ws = await driverWorkspace(await o.driver.ctx());
    if (ws.profile === null) throw new Error("profile missing");
    expect(ws.eligible).toBe(false);
    expect(ws.queue).toEqual([]);
    expect(ws.history.map((h) => h.id)).toContain(o.id);
    expect(ws.earnings.map((e) => e.type)).toContain("reimbursement");
    expect((await o.driver.call("driver.accept", { order_id: waiting.id })).status).toBe(403);
  });
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
async function uploadImage(c: Client, purpose: string): Promise<string> {
  const form = new FormData();
  form.set("purpose", purpose);
  form.set("file", new File([PNG as Uint8Array<ArrayBuffer>], "photo.png", { type: "image/png" }));
  const res = (await handleApi(new Request(`${ORIGIN}/api/upload`, { method: "POST", headers: { Origin: ORIGIN, Cookie: c.cookie, "CF-Connecting-IP": c.ip }, body: form }), env))!;
  if (res.status !== 200) throw new Error(`upload failed: ${res.status}`);
  return ((await res.json()) as { data: { key: string } }).data.key;
}
const slot = (id: string) => row("SELECT weekday, start_min, end_min, capacity, active FROM delivery_slots WHERE id = ?", id);

describe("delivery windows", () => {
  it("persist every submitted field: day, times, capacity and whether the window is active", async () => {
    expect((await (await staff("support")).call("admin.slot.save", { weekdays: [2], start: "07:00", end: "08:00", capacity: 3 })).status).toBe(403);
    const paused = await admin.must<{ ids: string[] }>("admin.slot.save", { weekdays: [2, 4, 4], start: "07:00", end: "08:00", capacity: 3, active: false });
    expect(paused.ids).toHaveLength(2); // one window per distinct day
    expect(await slot(paused.ids[0])).toEqual({ weekday: 2, start_min: 420, end_min: 480, capacity: 3, active: 0 }); // "not active" is stored, not ignored
    expect(await slot(paused.ids[1])).toEqual({ weekday: 4, start_min: 420, end_min: 480, capacity: 3, active: 0 });

    const created = await admin.must<{ ids: string[] }>("admin.slot.save", { weekdays: [3], start: "07:00", end: "08:00", capacity: 4 });
    const [id] = created.ids;
    expect(await slot(id)).toEqual({ weekday: 3, start_min: 420, end_min: 480, capacity: 4, active: 1 }); // the "add" form has no tick box: new windows start active

    await admin.must("admin.slot.save", { id, weekdays: [5], start: "07:30", end: "09:00", capacity: 9, active: true });
    expect(await slot(id)).toEqual({ weekday: 5, start_min: 450, end_min: 540, capacity: 9, active: 1 }); // the day can be changed, not just the times
    expect((await admin.call("admin.slot.save", { id, weekdays: [1, 2], start: "07:30", end: "09:00", capacity: 9, active: true })).status).toBe(400); // one window, one day
    expect((await admin.call("admin.slot.save", { id: "slt_missing", start: "07:30", end: "09:00", capacity: 9 })).status).toBe(404);
    expect(await slot(id)).toMatchObject({ weekday: 5, active: 1 });

    await admin.must("admin.slot.save", { id, start: "07:30", end: "09:00", capacity: 0 }); // unticked box on the edit form
    expect(await slot(id)).toEqual({ weekday: 5, start_min: 450, end_min: 540, capacity: 0, active: 0 });
    const audit = await rows<{ meta: string }>("SELECT meta FROM audit_log WHERE action = 'slot.save' AND entity_id = ? ORDER BY created_at", id);
    expect(JSON.parse(audit[audit.length - 1].meta)).toMatchObject({ capacity: 0, active: false });

    // Paused windows are never offered at checkout.
    const jam = await product(grocery.branchId, "Jam", "2");
    const b = await basket(grocery.branchId, [[jam, 1]]);
    const offered = new Set(b.quote.slots.map((s) => s.slot_id));
    expect([...paused.ids, id].some((x) => offered.has(x))).toBe(false);
    expect(offered.size).toBeGreaterThan(0);
  });
});

describe("shopper earnings and finance exceptions", () => {
  it("earnings rows carry the order they belong to", async () => {
    const eggs = await product(grocery.branchId, "Eggs", "3");
    const o = await shopping(grocery.branchId, [[eggs, 1]]);
    await o.driver.must("driver.itemFound", { item_id: o.itemIds[0] });
    await o.driver.must("driver.purchased", { order_id: o.id, receipt_gbp: "3.00" });
    await o.driver.must("driver.enRoute", { order_id: o.id });
    await o.driver.must("driver.delivered", { order_id: o.id, note: "Handed over at the door" });
    const ref = (await row("SELECT ref FROM orders WHERE id = ?", o.id))!.ref;
    const ws = await driverWorkspace(await o.driver.ctx());
    if (ws.profile === null) throw new Error("profile missing");
    expect(ws.earnings.find((e) => e.order_id === o.id)).toMatchObject({ order_id: o.id, ref, type: "reimbursement", amount_pence: 300 });
    const ex = await financeExceptions(await admin.ctx());
    expect(ex.earnings.find((e) => e.order_id === o.id)).toMatchObject({ ref, amount_pence: 300 });
  });

  it("a cancelled order whose refund failed is listed until staff have really refunded it", async () => {
    const soap = await product(grocery.branchId, "Soap", "5"); // £6.00 + £4.99
    const o = await placed(grocery.branchId, [[soap, 1]]);
    stripeDouble.failNext.refund = true;
    await o.customer.must("order.cancel", { order_id: o.id, reason: "Ordered twice" });
    expect(await order(o.id)).toMatchObject({ status: "cancelled", paid_pence: 1099, refunded_pence: 0 });
    const ex = await financeExceptions(await admin.ctx());
    expect(ex.unrefundedCancellations.find((u) => u.entity_id === o.id)).toMatchObject({ entity_type: "order", paid_pence: 1099, refunded_pence: 0, outstanding_pence: 1099, cancel_reason: "Ordered twice" });
    expect(ex.refunds.some((r) => r.entity_id === o.id)).toBe(true);

    // Staff re-issue the refund; it is bounded by what is still held and never repeated.
    expect((await admin.call("admin.refund", { entity_type: "order", entity_id: o.id, amount_gbp: "20", reason: "Re-issue", idem_key: uniq("r") })).status).toBe(400);
    const again = { entity_type: "order", entity_id: o.id, amount_gbp: "10.99", reason: "Refund re-issued after the first attempt failed", idem_key: uniq("r") };
    await admin.must("admin.refund", again);
    expect((await admin.must("admin.refund", again)).duplicate).toBe(true);
    expect(await order(o.id)).toMatchObject({ status: "cancelled", payment_status: "refunded", refunded_pence: 1099, total_pence: 1099 });
    expect(stripeDouble.intents.get(o.session.payment_intent!)!.refunded).toBe(1099);
    expect((await financeExceptions(await admin.ctx())).unrefundedCancellations.some((u) => u.entity_id === o.id)).toBe(false);
    expect((await admin.call("admin.refund", { ...again, idem_key: uniq("r") })).status).toBe(409); // nothing left to refund
  });
});

describe("catalogue images and categories", () => {
  it("a product image can be removed or replaced; images on past orders are kept", async () => {
    const first = await uploadImage(admin, "product");
    const created = await admin.must<{ id: string }>("admin.product.save", { branch_id: grocery.branchId, name: `Honey ${uniq()}`, source: "Shelf price checked in store", checked_on: today(), orderable: true, publish: true, image_key: first, variants: [{ label: "", unit: "each", cost_gbp: "4", availability: "in_stock", active: true }] });
    const details = { id: created.id, branch_id: grocery.branchId, name: `Honey ${uniq()}`, source: "Shelf price checked in store", checked_on: today(), orderable: true, publish: true, variants: [{ id: (await row("SELECT id FROM variants WHERE product_id = ?", created.id))!.id, label: "", unit: "each", cost_gbp: "4", availability: "in_stock", active: true }] };
    const second = await uploadImage(admin, "product");
    await admin.must("admin.product.save", { ...details, image_key: second });
    expect(await env.BUCKET!.head(first)).toBeNull(); // the replaced file is not left behind
    expect(await row("SELECT 1 AS x FROM uploads WHERE key = ?", first)).toBeNull();

    expect((await (await staff("support")).call("admin.product.image.remove", { id: created.id })).status).toBe(403);
    expect((await admin.call("admin.product.image.remove", { id: "prd_missing" })).status).toBe(404);
    expect(await admin.must("admin.product.image.remove", { id: created.id })).toEqual({ removed: true });
    expect(await row("SELECT image_key, status FROM products WHERE id = ?", created.id)).toEqual({ image_key: null, status: "published" });
    expect(await env.BUCKET!.head(second)).toBeNull();
    expect((await row("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'product.image_remove' AND entity_id = ?", created.id))!.n).toBe(1);
    expect(await admin.must("admin.product.image.remove", { id: created.id })).toEqual({ removed: false });

    // An image a customer's order line points at survives its removal from the catalogue.
    const third = await uploadImage(admin, "product");
    await admin.must("admin.product.save", { ...details, image_key: third });
    const variantId = details.variants[0].id as string;
    const o = await placed(grocery.branchId, [[variantId, 1]]);
    expect((await row("SELECT image_key FROM order_items WHERE order_id = ?", o.id))!.image_key).toBe(third);
    await admin.must("admin.product.image.remove", { id: created.id });
    expect(await env.BUCKET!.head(third)).not.toBeNull();
  });

  it("a switched-off category is no longer offered as a shop filter", async () => {
    const name = `Seasonal ${uniq()}`;
    const made = await admin.must<{ id: string }>("admin.category.save", { name, kind: "retail", active: true, bookings_enabled: true });
    await product(grocery.branchId, "Advent calendar", "6", { category_id: made.id });
    const customer = await signUp();
    expect((await getBranch(await customer.ctx(), grocery.slug, {}))!.categories.some((c) => c.name === name)).toBe(true);
    expect((await admin.call("admin.category.delete", { id: made.id })).status).toBe(409); // products are filed under it
    await admin.must("admin.category.save", { id: made.id, name, kind: "retail", active: false, bookings_enabled: true });
    expect((await getBranch(await customer.ctx(), grocery.slug, {}))!.categories.some((c) => c.name === name)).toBe(false);
  });
});

describe("shopper/driver service areas", () => {
  it("the open queue and taking an order from it follow the areas a shopper has said they cover", async () => {
    const tea = await product(grocery.branchId, "Tea", "3");
    const o = await placed(grocery.branchId, [[tea, 1]]); // delivered to RM9
    const profile = { phone: "07700 900777", base_postcode: "RM9 5XX", vehicle: "Car" };
    const queued = async (d: Client) => { const ws = await driverWorkspace(await d.ctx()); return ws.profile !== null && ws.queue.some((q) => q.id === o.id); };

    const anywhere = await shopper("Any Area"); // no areas listed: everywhere we deliver
    const elsewhere = await shopper("Barking Only");
    await elsewhere.must("driver.profile", { ...profile, areas: "IG11, E6" });
    const local = await shopper("Romford Postcodes");
    await local.must("driver.profile", { ...profile, areas: "RM" });
    expect(await queued(anywhere)).toBe(true);
    expect(await queued(local)).toBe(true);
    expect(await queued(elsewhere)).toBe(false);

    const refused = await elsewhere.call("driver.accept", { order_id: o.id });
    expect(refused.status).toBe(403);
    expect(refused.error?.message).toContain("outside the areas");
    expect((await row("SELECT status, driver_id FROM orders WHERE id = ?", o.id))).toEqual({ status: "placed", driver_id: null });

    // Staff can still give the order to them directly, and then it is theirs to take.
    await admin.must("admin.order.offer", { order_id: o.id, driver_id: elsewhere.userId, reason: "Only shopper free this evening" });
    const ws = await driverWorkspace(await elsewhere.ctx());
    expect(ws.profile !== null && ws.offers.map((x) => x.id)).toEqual([o.id]);
    await elsewhere.must("driver.accept", { order_id: o.id });
    expect((await row("SELECT status, driver_id FROM orders WHERE id = ?", o.id))).toEqual({ status: "assigned", driver_id: elsewhere.userId });

    // Widening their areas opens the queue to them for the next order.
    const next = await placed(grocery.branchId, [[tea, 1]]);
    await anywhere.must("driver.profile", { ...profile, areas: "IG11" });
    expect((await anywhere.call("driver.accept", { order_id: next.id })).status).toBe(403);
    await anywhere.must("driver.profile", { ...profile, areas: "IG11 RM9" });
    await anywhere.must("driver.accept", { order_id: next.id });
  });
});
