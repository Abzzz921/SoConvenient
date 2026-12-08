// Authoritative pricing rules. All amounts are integer GBP pence.
// Percentages are rounded to the nearest penny (half-up) using integer maths only.

export const COMMISSION_PERCENT = 10;
export const GROCERY_MARKUP_PERCENT = 20;
export const GENERAL_TIER_PENCE = 3000; // first £30 of each product
export const GENERAL_LOW_PERCENT = 20;
export const GENERAL_HIGH_PERCENT = 10;

export type RetailKind = "grocery" | "general";

function assertPence(n: number): void {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Amount must be a non-negative integer number of pence");
}

/** percent of an amount, rounded half-up to the nearest penny. */
export function percentOf(pence: number, percent: number): number {
  assertPence(pence);
  return Math.floor((pence * percent + 50) / 100);
}

/** Markup added to one unit's shop price. */
export function unitMarkup(costPence: number, kind: RetailKind): number {
  assertPence(costPence);
  if (kind === "grocery") return percentOf(costPence, GROCERY_MARKUP_PERCENT);
  const low = Math.min(costPence, GENERAL_TIER_PENCE);
  const high = Math.max(costPence - GENERAL_TIER_PENCE, 0);
  // Tiers are summed before rounding so £30.01 gives £6.001 → £6.00.
  return Math.floor((low * GENERAL_LOW_PERCENT + high * GENERAL_HIGH_PERCENT + 50) / 100);
}

/** Customer price for one unit. Quantity multiplies this figure. */
export function unitPrice(costPence: number, kind: RetailKind): number {
  return costPence + unitMarkup(costPence, kind);
}

export function lineTotal(unitPricePence: number, qty: number): number {
  assertPence(unitPricePence);
  if (!Number.isInteger(qty) || qty < 0) throw new Error("Quantity must be a non-negative integer");
  return unitPricePence * qty;
}

export function orderTotals(lines: { unitPricePence: number; qty: number }[], feePence: number) {
  assertPence(feePence);
  const itemsPence = lines.reduce((sum, l) => sum + lineTotal(l.unitPricePence, l.qty), 0);
  return { itemsPence, feePence, totalPence: itemsPence + feePence };
}

/**
 * Service split. Commission is a flat 10% of the commissionable amount; tips are never
 * commissionable. Whether materials are commissionable is a founder decision passed in explicitly.
 */
export function serviceSplit(labourPence: number, materialsPence: number, materialsCommissionable: boolean) {
  assertPence(labourPence);
  assertPence(materialsPence);
  const totalPence = labourPence + materialsPence;
  const commissionPence = percentOf(labourPence + (materialsCommissionable ? materialsPence : 0), COMMISSION_PERCENT);
  return { totalPence, commissionPence, entitlementPence: totalPence - commissionPence };
}

/** Labour charge for an hourly booking measured in half-hour units. */
export function hourlyLabour(ratePence: number, halfHours: number): number {
  assertPence(ratePence);
  if (!Number.isInteger(halfHours) || halfHours < 1) throw new Error("Duration must be at least half an hour");
  return Math.floor((ratePence * halfHours + 1) / 2);
}
