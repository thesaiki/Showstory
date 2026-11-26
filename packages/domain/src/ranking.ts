import type { Cents } from "./money.js";

export type Rating = "bad" | "good" | "better" | "best";
export const RATING_VALUE: Record<Rating, number> = { bad: 0, good: 1, better: 2, best: 3 };
const MAX_RATING = 3;

export type Fact = number | string | boolean | null | undefined;
export type ListingFacts = Record<string, Fact>;

export type RuleOp = ">=" | "<=" | "==" | "!=" | "in" | "truthy";
export interface Rule {
  field: string;
  op: RuleOp;
  value?: number | string | boolean | Array<number | string>;
}

export interface Criterion {
  id: string;
  kind: "must" | "nice";
  label: string;
  /** Null for free-text criteria that only a buyer can judge on site. */
  rule: Rule | null;
}

export interface CaptureItem {
  criterionId: string;
  met?: boolean | null;
  rating?: Rating | null;
}

export interface RankInput {
  maxPrice: Cents | null;
  buyers: string[];
  criteria: Criterion[];
  /** weights[buyerId][criterionId] = 0..5; missing = 0 (ignored). */
  weights: Record<string, Record<string, number>>;
  listings: Array<{ id: string; price: Cents | null; facts: ListingFacts }>;
  /** captures[listingId][buyerId] = items */
  captures: Record<string, Record<string, CaptureItem[]>>;
}

export interface FailReason {
  code: "over_max_price" | "must_have_failed";
  criterionId?: string;
  label: string;
}

export interface Disagreement {
  kind: "score" | "item" | "must_have";
  criterionId?: string;
  label: string;
  /** buyerId -> rating or score */
  values: Record<string, string | number | boolean>;
}

export interface RankedListing {
  listingId: string;
  status: "ranked" | "failed";
  failReasons: FailReason[];
  unverifiedMustHaves: string[];
  scores: Record<string, number | null>;
  combined: number | null;
  disagreements: Disagreement[];
  rank: number | null;
}

export const SCORE_DISAGREEMENT = 0.25;
export const ITEM_DISAGREEMENT_STEPS = 2;

/** Evaluate a rule against listing facts. undefined = cannot tell (missing data). */
export function evaluateRule(rule: Rule, facts: ListingFacts): boolean | undefined {
  const v = facts[rule.field];
  if (v === undefined || v === null || v === "") return undefined;
  switch (rule.op) {
    case "truthy":
      return Boolean(v);
    case ">=":
      return typeof v === "number" && typeof rule.value === "number" ? v >= rule.value : undefined;
    case "<=":
      return typeof v === "number" && typeof rule.value === "number" ? v <= rule.value : undefined;
    case "==":
      return norm(v) === norm(rule.value as Fact);
    case "!=":
      return norm(v) !== norm(rule.value as Fact);
    case "in":
      return Array.isArray(rule.value) ? rule.value.map(norm).includes(norm(v)) : undefined;
  }
}

const norm = (x: Fact) => (typeof x === "string" ? x.trim().toLowerCase() : x);

export function rankListings(input: RankInput): RankedListing[] {
  const results = input.listings.map((l) => rankOne(input, l));
  const ranked = results
    .filter((r) => r.status === "ranked")
    .sort((a, b) => {
      const ca = a.combined ?? -1;
      const cb = b.combined ?? -1;
      if (cb !== ca) return cb - ca;
      // tie-break: the home nobody hates wins
      const ma = minScore(a);
      const mb = minScore(b);
      if (mb !== ma) return mb - ma;
      return a.listingId.localeCompare(b.listingId);
    });
  ranked.forEach((r, i) => (r.rank = i + 1));
  const failed = results.filter((r) => r.status === "failed").sort((a, b) => a.listingId.localeCompare(b.listingId));
  return [...ranked, ...failed];
}

function minScore(r: RankedListing): number {
  const s = Object.values(r.scores).filter((x): x is number => x !== null);
  return s.length ? Math.min(...s) : -1;
}

function rankOne(input: RankInput, listing: RankInput["listings"][number]): RankedListing {
  const failReasons: FailReason[] = [];
  const unverified: string[] = [];
  const disagreements: Disagreement[] = [];
  const caps = input.captures[listing.id] ?? {};

  if (input.maxPrice !== null && listing.price !== null && listing.price > input.maxPrice) {
    failReasons.push({ code: "over_max_price", label: "Over max price" });
  }

  for (const c of input.criteria.filter((c) => c.kind === "must")) {
    const auto = c.rule ? evaluateRule(c.rule, listing.facts) : undefined;
    if (auto === false) {
      failReasons.push({ code: "must_have_failed", criterionId: c.id, label: c.label });
      continue;
    }
    const verdicts: Record<string, boolean> = {};
    for (const b of input.buyers) {
      const item = caps[b]?.find((i) => i.criterionId === c.id);
      if (item?.met === true || item?.met === false) verdicts[b] = item.met;
    }
    const vs = Object.values(verdicts);
    if (vs.length && vs.every((x) => x === false)) {
      failReasons.push({ code: "must_have_failed", criterionId: c.id, label: c.label });
    } else if (vs.includes(true) && vs.includes(false)) {
      disagreements.push({ kind: "must_have", criterionId: c.id, label: c.label, values: verdicts });
      unverified.push(c.id);
    } else if (auto === undefined && !vs.length) {
      unverified.push(c.id);
    }
  }

  const nice = input.criteria.filter((c) => c.kind === "nice");
  const scores: Record<string, number | null> = {};
  for (const b of input.buyers) {
    let num = 0;
    let den = 0;
    for (const c of nice) {
      const w = input.weights[b]?.[c.id] ?? 0;
      if (w <= 0) continue;
      const item = caps[b]?.find((i) => i.criterionId === c.id);
      let r: number | undefined;
      if (item?.rating) r = RATING_VALUE[item.rating];
      else if (c.rule) {
        const auto = evaluateRule(c.rule, listing.facts);
        if (auto !== undefined) r = auto ? MAX_RATING : 0;
      }
      if (r === undefined) continue;
      num += w * r;
      den += w * MAX_RATING;
    }
    scores[b] = den ? round3(num / den) : null;
  }

  const known = input.buyers.filter((b) => scores[b] !== null);
  const combined = known.length ? round3(known.reduce((s, b) => s + (scores[b] as number), 0) / known.length) : null;

  for (let i = 0; i < known.length; i++)
    for (let j = i + 1; j < known.length; j++) {
      const a = known[i]!;
      const b = known[j]!;
      if (Math.abs((scores[a] as number) - (scores[b] as number)) >= SCORE_DISAGREEMENT)
        disagreements.push({ kind: "score", label: "Overall score", values: { [a]: scores[a]!, [b]: scores[b]! } });
    }

  for (const c of nice) {
    const rated: Record<string, Rating> = {};
    for (const b of input.buyers) {
      const r = caps[b]?.find((i) => i.criterionId === c.id)?.rating;
      if (r) rated[b] = r;
    }
    const vals = Object.values(rated).map((r) => RATING_VALUE[r]);
    if (vals.length >= 2 && Math.max(...vals) - Math.min(...vals) >= ITEM_DISAGREEMENT_STEPS)
      disagreements.push({ kind: "item", criterionId: c.id, label: c.label, values: rated });
  }

  return {
    listingId: listing.id,
    status: failReasons.length ? "failed" : "ranked",
    failReasons,
    unverifiedMustHaves: unverified,
    scores,
    combined,
    disagreements,
    rank: null,
  };
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;
