import { describe, expect, it } from "vitest";
import { hourlyLabour, lineTotal, orderTotals, percentOf, serviceSplit, unitMarkup, unitPrice } from "../app/shared/pricing";
import { gbp, londonToMs, londonParts, normalisePostcode, parseGbp } from "../app/shared/format";
import { areaCovers } from "../app/.server/core";

describe("service commission (flat 10%)", () => {
  it("£50 and £100 services", () => {
    expect(serviceSplit(5000, 0, false)).toEqual({ totalPence: 5000, commissionPence: 500, entitlementPence: 4500 });
    expect(serviceSplit(10000, 0, false)).toEqual({ totalPence: 10000, commissionPence: 1000, entitlementPence: 9000 });
  });
  it("rounds to the nearest penny and never goes negative", () => {
    expect(serviceSplit(1005, 0, false).commissionPence).toBe(101); // £1.005 → £1.01
    expect(serviceSplit(1004, 0, false).commissionPence).toBe(100);
    expect(serviceSplit(0, 0, false)).toEqual({ totalPence: 0, commissionPence: 0, entitlementPence: 0 });
    expect(() => serviceSplit(-1, 0, false)).toThrow();
  });
  it("materials are commissionable only when the founder has decided so", () => {
    expect(serviceSplit(10000, 5000, false)).toEqual({ totalPence: 15000, commissionPence: 1000, entitlementPence: 14000 });
    expect(serviceSplit(10000, 5000, true)).toEqual({ totalPence: 15000, commissionPence: 1500, entitlementPence: 13500 });
  });
  it("hourly labour in half-hour units", () => {
    expect(hourlyLabour(4000, 3)).toBe(6000);
    expect(hourlyLabour(3333, 1)).toBe(1667); // £16.665 → £16.67
    expect(() => hourlyLabour(4000, 0)).toThrow();
  });
});

describe("grocery markup (20%)", () => {
  it("£25 basket with the £4.99 fee is £34.99; £50 basket is £64.99", () => {
    expect(orderTotals([{ unitPricePence: unitPrice(2500, "grocery"), qty: 1 }], 499).totalPence).toBe(3499);
    expect(orderTotals([{ unitPricePence: unitPrice(5000, "grocery"), qty: 1 }], 499).totalPence).toBe(6499);
  });
  it("applies per unit with pennies and quantities", () => {
    expect(unitPrice(99, "grocery")).toBe(119); // 19.8p → 20p
    expect(unitPrice(1, "grocery")).toBe(1); // 0.2p → 0p
    expect(unitPrice(3, "grocery")).toBe(4); // 0.6p → 1p
    expect(lineTotal(unitPrice(125, "grocery"), 4)).toBe(600);
    const basket = orderTotals([{ unitPricePence: unitPrice(125, "grocery"), qty: 4 }, { unitPricePence: unitPrice(99, "grocery"), qty: 3 }], 499);
    expect(basket).toEqual({ itemsPence: 957, feePence: 499, totalPence: 1456 });
  });
});

describe("general retail markup (20% on the first £30 of each product, 10% above)", () => {
  it.each([[3000, 3600], [3001, 3601], [5000, 5800], [10000, 11300], [25000, 27800], [100000, 110300]])("cost %i → price %i", (cost, price) => {
    expect(unitPrice(cost, "general")).toBe(price);
  });
  it("is per product, not per basket: two £50 products are £116, not £113", () => {
    expect(lineTotal(unitPrice(5000, "general"), 2)).toBe(11600);
    expect(orderTotals([{ unitPricePence: unitPrice(5000, "general"), qty: 1 }, { unitPricePence: unitPrice(5000, "general"), qty: 1 }], 0).itemsPence).toBe(11600);
  });
  it("rounds the combined tiers to the nearest penny", () => {
    expect(unitMarkup(3005, "general")).toBe(601); // 600 + 0.5 → 601
    expect(unitMarkup(3004, "general")).toBe(600);
    expect(unitMarkup(2999, "general")).toBe(600); // 599.8 → 600
  });
  it("rejects negative, fractional and unsafe amounts", () => {
    expect(() => unitPrice(-1, "general")).toThrow();
    expect(() => unitPrice(10.5, "grocery")).toThrow();
    expect(() => lineTotal(100, -1)).toThrow();
    expect(() => percentOf(Number.MAX_SAFE_INTEGER + 1, 10)).toThrow();
  });
});

describe("formatting and geography helpers", () => {
  it("formats and parses pounds exactly", () => {
    expect(gbp(3499)).toBe("£34.99");
    expect(gbp(110300)).toBe("£1,103.00");
    expect(gbp(-250)).toBe("−£2.50");
    expect(parseGbp("£1,103.00")).toBe(110300);
    expect(parseGbp("12.5")).toBe(1250);
    expect(parseGbp("0.07")).toBe(7);
    expect(parseGbp("1.005")).toBeNull();
    expect(parseGbp("-5")).toBeNull();
    expect(parseGbp("abc")).toBeNull();
  });
  it("validates and normalises UK postcodes", () => {
    expect(normalisePostcode("rm95xx")).toEqual({ postcode: "RM9 5XX", outward: "RM9" });
    expect(normalisePostcode("EC1A 1BB")?.outward).toBe("EC1A");
    expect(normalisePostcode("12345")).toBeNull();
  });
  it("matches service areas without prefix collisions", () => {
    expect(areaCovers(["RM"], "RM9")).toBe(true);
    expect(areaCovers(["E"], "E6")).toBe(true);
    expect(areaCovers(["E"], "EC1A")).toBe(false);
    expect(areaCovers(["E1"], "E10")).toBe(false);
    expect(areaCovers(["IG11"], "IG11")).toBe(true);
    expect(areaCovers(["RM"], "IG11")).toBe(false);
  });
  it("converts London wall-clock time across daylight saving", () => {
    const winter = londonToMs("2027-01-15", 9 * 60)!;
    const summer = londonToMs("2027-07-15", 9 * 60)!;
    expect(new Date(winter).toISOString()).toBe("2027-01-15T09:00:00.000Z");
    expect(new Date(summer).toISOString()).toBe("2027-07-15T08:00:00.000Z");
    expect(londonParts(summer)).toMatchObject({ date: "2027-07-15", minutes: 540, weekday: 4 });
  });
});
