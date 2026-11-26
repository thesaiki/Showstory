import { describe, expect, it } from "vitest";
import { LTT_TABLES, findTable, quoteLtt, taxFromBrackets } from "../src/jurisdiction/ontario-ltt.js";
import { dollars } from "../src/money.js";

describe("Ontario land transfer tax", () => {
  const on = findTable("CA-ON", "2026-11-26").brackets;

  it("charges 0.5 % on the first $55,000", () => {
    expect(taxFromBrackets(dollars(55_000), on)).toBe(dollars(275));
  });

  it("prices a $500,000 home at $6,475", () => {
    // 275 + 1,950 + 2,250 + 2,000
    expect(taxFromBrackets(dollars(500_000), on)).toBe(dollars(6_475));
  });

  it("applies 2.5 % above $2 M for one- or two-family residential", () => {
    // to $2M: 275 + 1,950 + 2,250 + 32,000 = 36,475; +2.5 % of 500k = 12,500
    expect(taxFromBrackets(dollars(2_500_000), on)).toBe(dollars(48_975));
  });

  it("matches ontario.ca's shortcut formulas for one or two SFRs", () => {
    // ontario.ca: up to $400,000: VOC × 0.015 − $1,525; over $400,000: VOC × 0.02 − $3,525
    for (const p of [300_000, 400_000]) expect(taxFromBrackets(dollars(p), on)).toBe(dollars(p * 0.015 - 1_525));
    for (const p of [400_001, 750_000, 1_999_999]) expect(taxFromBrackets(dollars(p), on)).toBe(dollars(p * 0.02 - 3_525));
  });

  it("is zero at zero", () => {
    expect(taxFromBrackets(0, on)).toBe(0);
  });

  it("rejects fractional cents", () => {
    expect(() => taxFromBrackets(1.5, on)).toThrow();
  });
});

describe("Toronto MLTT", () => {
  it("matches the provincial amount up to $2 M", () => {
    const q = quoteLtt({ price: dollars(1_000_000), closingDate: "2026-11-26", inToronto: true, firstTimeBuyer: false });
    expect(q.provincial).toBe(dollars(16_475));
    expect(q.municipal).toBe(dollars(16_475));
    expect(q.total).toBe(dollars(32_950));
  });

  it("uses the April 2026 luxury brackets after 1 April 2026", () => {
    // to $3M: 36,475 + 25,000 = 61,475; 3M–4M at 4.40 % = 44,000; 4M–4.5M at 5.45 % = 27,250
    const q = quoteLtt({ price: dollars(4_500_000), closingDate: "2026-04-01", inToronto: true, firstTimeBuyer: false });
    expect(q.municipal).toBe(dollars(132_725));
    expect(q.tables).toContain("toronto-mltt-2026-04");
  });

  it("uses the 2024 brackets for a closing on 31 March 2026", () => {
    // to $3M: 61,475; 3M–4M at 3.5 % = 35,000; 4M–4.5M at 4.5 % = 22,500
    const q = quoteLtt({ price: dollars(4_500_000), closingDate: "2026-03-31", inToronto: true, firstTimeBuyer: false });
    expect(q.municipal).toBe(dollars(118_975));
  });

  it("caps first-time buyer refunds at $4,000 provincial and $4,475 Toronto", () => {
    const q = quoteLtt({ price: dollars(900_000), closingDate: "2026-11-26", inToronto: true, firstTimeBuyer: true });
    expect(q.provincialRefund).toBe(dollars(4_000));
    expect(q.municipalRefund).toBe(dollars(4_475));
    expect(q.total).toBe(q.provincial + q.municipal - dollars(8_475));
  });

  it("never refunds more than the tax", () => {
    const q = quoteLtt({ price: dollars(300_000), closingDate: "2026-11-26", inToronto: false, firstTimeBuyer: true });
    expect(q.provincial).toBe(dollars(2_975));
    expect(q.total).toBe(0);
  });

  it("does not flag current brackets, which were checked against ontario.ca and toronto.ca", () => {
    const q = quoteLtt({ price: dollars(800_000), closingDate: "2026-11-26", inToronto: true, firstTimeBuyer: false });
    expect(q.needsVerification).toBe(false);
  });

  it("flags first-time-buyer refunds, whose caps are not yet officially verified", () => {
    const q = quoteLtt({ price: dollars(800_000), closingDate: "2026-11-26", inToronto: true, firstTimeBuyer: true });
    expect(q.needsVerification).toBe(true);
  });

  it("flags Toronto's pre-April-2026 brackets as unverified", () => {
    const q = quoteLtt({ price: dollars(800_000), closingDate: "2026-03-01", inToronto: true, firstTimeBuyer: false });
    expect(q.needsVerification).toBe(true);
  });
});

describe("rate table integrity", () => {
  it("has contiguous, non-overlapping date ranges per jurisdiction", () => {
    for (const j of ["CA-ON", "CA-ON-TORONTO"] as const) {
      const ts = LTT_TABLES.filter((t) => t.jurisdiction === j).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
      for (let i = 1; i < ts.length; i++) expect(ts[i - 1]!.effectiveTo).toBe(ts[i]!.effectiveFrom);
      expect(ts.at(-1)!.effectiveTo).toBeNull();
    }
  });

  it("has ascending brackets ending in an open bracket", () => {
    for (const t of LTT_TABLES) {
      const ups = t.brackets.map((b) => b.upTo);
      expect(ups.at(-1)).toBeNull();
      const finite = ups.slice(0, -1) as number[];
      expect([...finite].sort((a, b) => a - b)).toEqual(finite);
    }
  });
});
