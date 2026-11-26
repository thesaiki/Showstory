import { applyBps, dollars, type Cents } from "../money.js";

/**
 * Land transfer tax as dated, versioned rate tables.
 * Rates are data, not code: a new table is added with a new effectiveFrom, old ones stay
 * so a closing date in the past still prices correctly.
 */
export interface Bracket {
  /** Upper bound of this bracket in cents (inclusive); null = no upper bound. */
  upTo: Cents | null;
  /** Marginal rate in basis points. */
  rateBps: number;
}

export interface LttRateTable {
  id: string;
  jurisdiction: "CA-ON" | "CA-ON-TORONTO";
  /** Only residential land with one or two single-family residences is modelled. */
  propertyClass: "residential-1-2-sfr";
  effectiveFrom: string; // ISO date, inclusive
  effectiveTo: string | null; // ISO date, exclusive
  brackets: Bracket[];
  firstTimeBuyerRefundMax: Cents;
  sourceUrl: string;
  /** Brackets: "official" once checked against the government page; "secondary" until then. */
  verification: "official" | "secondary";
  /** The first-time-buyer refund cap is verified separately: the rate pages don't state it. */
  refundVerification: "official" | "secondary";
  /** Date and URL the brackets were last checked against, when official. */
  verifiedOn?: string;
}

const ON_BRACKETS: Bracket[] = [
  { upTo: dollars(55_000), rateBps: 50 },
  { upTo: dollars(250_000), rateBps: 100 },
  { upTo: dollars(400_000), rateBps: 150 },
  { upTo: dollars(2_000_000), rateBps: 200 },
  { upTo: null, rateBps: 250 },
];

const TORONTO_BASE: Bracket[] = [
  { upTo: dollars(55_000), rateBps: 50 },
  { upTo: dollars(250_000), rateBps: 100 },
  { upTo: dollars(400_000), rateBps: 150 },
  { upTo: dollars(2_000_000), rateBps: 200 },
  { upTo: dollars(3_000_000), rateBps: 250 },
];

export const LTT_TABLES: LttRateTable[] = [
  {
    id: "on-ltt-2017",
    jurisdiction: "CA-ON",
    propertyClass: "residential-1-2-sfr",
    effectiveFrom: "2017-01-01",
    effectiveTo: null,
    brackets: ON_BRACKETS,
    firstTimeBuyerRefundMax: dollars(4_000),
    sourceUrl: "https://www.ontario.ca/document/land-transfer-tax/calculating-land-transfer-tax",
    verification: "official",
    refundVerification: "secondary",
    verifiedOn: "2026-11-26",
  },
  {
    id: "toronto-mltt-2024",
    jurisdiction: "CA-ON-TORONTO",
    propertyClass: "residential-1-2-sfr",
    effectiveFrom: "2024-01-01",
    effectiveTo: "2026-04-01",
    brackets: [
      ...TORONTO_BASE,
      { upTo: dollars(4_000_000), rateBps: 350 },
      { upTo: dollars(5_000_000), rateBps: 450 },
      { upTo: dollars(10_000_000), rateBps: 550 },
      { upTo: dollars(20_000_000), rateBps: 650 },
      { upTo: null, rateBps: 750 },
    ],
    firstTimeBuyerRefundMax: dollars(4_475),
    sourceUrl:
      "https://www.toronto.ca/services-payments/property-taxes-utilities/municipal-land-transfer-tax-mltt/municipal-land-transfer-tax-mltt-rates-and-fees",
    verification: "secondary",
    refundVerification: "secondary",
  },
  {
    id: "toronto-mltt-2026-04",
    jurisdiction: "CA-ON-TORONTO",
    propertyClass: "residential-1-2-sfr",
    effectiveFrom: "2026-04-01",
    effectiveTo: null,
    brackets: [
      ...TORONTO_BASE,
      { upTo: dollars(4_000_000), rateBps: 440 },
      { upTo: dollars(5_000_000), rateBps: 545 },
      { upTo: dollars(10_000_000), rateBps: 650 },
      { upTo: dollars(20_000_000), rateBps: 755 },
      { upTo: null, rateBps: 860 },
    ],
    firstTimeBuyerRefundMax: dollars(4_475),
    sourceUrl:
      "https://www.toronto.ca/services-payments/property-taxes-utilities/municipal-land-transfer-tax-mltt/municipal-land-transfer-tax-mltt-rates-and-fees",
    verification: "official",
    refundVerification: "secondary",
    verifiedOn: "2026-11-26",
  },
];

export function findTable(
  jurisdiction: LttRateTable["jurisdiction"],
  onDate: string,
  tables: LttRateTable[] = LTT_TABLES,
): LttRateTable {
  const t = tables.find(
    (x) =>
      x.jurisdiction === jurisdiction &&
      x.effectiveFrom <= onDate &&
      (x.effectiveTo === null || onDate < x.effectiveTo),
  );
  if (!t) throw new Error(`No ${jurisdiction} LTT table in effect on ${onDate}`);
  return t;
}

export function taxFromBrackets(price: Cents, brackets: Bracket[]): Cents {
  if (!Number.isInteger(price) || price < 0) throw new Error("price must be non-negative integer cents");
  let tax = 0;
  let lower = 0;
  for (const b of brackets) {
    if (price <= lower) break;
    const upper = b.upTo === null ? price : Math.min(price, b.upTo);
    tax += applyBps(upper - lower, b.rateBps);
    if (b.upTo === null) break;
    lower = b.upTo;
  }
  return tax;
}

export interface LttQuote {
  provincial: Cents;
  municipal: Cents;
  provincialRefund: Cents;
  municipalRefund: Cents;
  total: Cents;
  tables: string[];
  /** True while any table used is only verified against secondary sources. */
  needsVerification: boolean;
}

export function quoteLtt(input: {
  price: Cents;
  closingDate: string;
  inToronto: boolean;
  firstTimeBuyer: boolean;
}): LttQuote {
  const on = findTable("CA-ON", input.closingDate);
  const provincial = taxFromBrackets(input.price, on.brackets);
  const provincialRefund = input.firstTimeBuyer ? Math.min(provincial, on.firstTimeBuyerRefundMax) : 0;
  const used = [on];
  let municipal = 0;
  let municipalRefund = 0;
  if (input.inToronto) {
    const to = findTable("CA-ON-TORONTO", input.closingDate);
    used.push(to);
    municipal = taxFromBrackets(input.price, to.brackets);
    municipalRefund = input.firstTimeBuyer ? Math.min(municipal, to.firstTimeBuyerRefundMax) : 0;
  }
  return {
    provincial,
    municipal,
    provincialRefund,
    municipalRefund,
    total: provincial - provincialRefund + municipal - municipalRefund,
    tables: used.map((t) => t.id),
    needsVerification: used.some(
      (t) => t.verification !== "official" || (input.firstTimeBuyer && t.refundVerification !== "official"),
    ),
  };
}
