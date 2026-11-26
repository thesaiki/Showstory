import { describe, expect, it } from "vitest";
import { evaluateRule, rankListings, type RankInput } from "../src/ranking.js";
import { dollars } from "../src/money.js";

const base = (): RankInput => ({
  maxPrice: dollars(1_200_000),
  buyers: ["alex", "sam"],
  criteria: [
    { id: "beds3", kind: "must", label: "3+ bedrooms", rule: { field: "beds", op: ">=", value: 3 } },
    { id: "quiet", kind: "must", label: "Quiet street", rule: null },
    { id: "garage", kind: "nice", label: "Garage", rule: { field: "garage", op: "truthy" } },
    { id: "kitchen", kind: "nice", label: "Updated kitchen", rule: null },
  ],
  weights: { alex: { garage: 5, kitchen: 1 }, sam: { garage: 1, kitchen: 5 } },
  listings: [
    { id: "A", price: dollars(1_100_000), facts: { beds: 3, garage: true } },
    { id: "B", price: dollars(1_300_000), facts: { beds: 4, garage: true } },
    { id: "C", price: dollars(1_000_000), facts: { beds: 2, garage: false } },
    { id: "D", price: dollars(1_150_000), facts: { beds: 3, garage: false } },
  ],
  captures: {},
});

describe("evaluateRule", () => {
  it("returns undefined when the fact is missing, never false", () => {
    expect(evaluateRule({ field: "beds", op: ">=", value: 3 }, {})).toBeUndefined();
  });
  it("compares strings case-insensitively", () => {
    expect(evaluateRule({ field: "type", op: "in", value: ["Detached", "Semi"] }, { type: "detached" })).toBe(true);
  });
});

describe("rankListings", () => {
  it("fails homes over max price or failing an evaluable must-have, and names the reason", () => {
    const r = rankListings(base());
    const b = r.find((x) => x.listingId === "B")!;
    const c = r.find((x) => x.listingId === "C")!;
    expect(b.status).toBe("failed");
    expect(b.failReasons.map((f) => f.code)).toEqual(["over_max_price"]);
    expect(c.failReasons).toEqual([{ code: "must_have_failed", criterionId: "beds3", label: "3+ bedrooms" }]);
    expect(r.slice(-2).every((x) => x.status === "failed")).toBe(true);
  });

  it("marks free-text must-haves as unverified until captured", () => {
    const a = rankListings(base()).find((x) => x.listingId === "A")!;
    expect(a.status).toBe("ranked");
    expect(a.unverifiedMustHaves).toEqual(["quiet"]);
  });

  it("fails a home when every buyer who checked a must-have says it is not met", () => {
    const input = base();
    input.captures = { A: { alex: [{ criterionId: "quiet", met: false }], sam: [{ criterionId: "quiet", met: false }] } };
    expect(rankListings(input).find((x) => x.listingId === "A")!.status).toBe("failed");
  });

  it("flags, but does not fail, a must-have the partners disagree on", () => {
    const input = base();
    input.captures = { A: { alex: [{ criterionId: "quiet", met: true }], sam: [{ criterionId: "quiet", met: false }] } };
    const a = rankListings(input).find((x) => x.listingId === "A")!;
    expect(a.status).toBe("ranked");
    expect(a.disagreements.some((d) => d.kind === "must_have")).toBe(true);
  });

  it("scores each buyer with their own weights and averages for the combined score", () => {
    const input = base();
    input.captures = {
      A: { alex: [{ criterionId: "kitchen", rating: "bad" }], sam: [{ criterionId: "kitchen", rating: "best" }] },
    };
    const a = rankListings(input).find((x) => x.listingId === "A")!;
    // alex: garage auto best (5*3) + kitchen bad (1*0) = 15 / 18
    expect(a.scores.alex).toBeCloseTo(15 / 18, 3);
    // sam: garage best (1*3) + kitchen best (5*3) = 18 / 18
    expect(a.scores.sam).toBe(1);
    expect(a.combined).toBeCloseTo((15 / 18 + 1) / 2, 2);
    expect(a.disagreements.find((d) => d.kind === "item")?.criterionId).toBe("kitchen");
  });

  it("raises a score disagreement at 0.25 apart", () => {
    const input = base();
    input.captures = {
      D: { alex: [{ criterionId: "kitchen", rating: "good" }], sam: [{ criterionId: "kitchen", rating: "best" }] },
    };
    const d = rankListings(input).find((x) => x.listingId === "D")!;
    // alex: garage 0 + kitchen 1*1 = 1/18 ; sam: garage 0 + kitchen 5*3 = 15/18
    expect(d.disagreements.some((x) => x.kind === "score")).toBe(true);
  });

  it("orders ranked homes by combined score and numbers them", () => {
    const input = base();
    input.captures = {
      A: { alex: [{ criterionId: "kitchen", rating: "good" }], sam: [{ criterionId: "kitchen", rating: "good" }] },
      D: { alex: [{ criterionId: "kitchen", rating: "best" }], sam: [{ criterionId: "kitchen", rating: "best" }] },
    };
    const r = rankListings(input).filter((x) => x.status === "ranked");
    expect(r.map((x) => [x.listingId, x.rank])).toEqual([
      ["A", 1],
      ["D", 2],
    ]);
  });

  it("returns a null score when a buyer has nothing weighted to judge", () => {
    const input = base();
    input.weights = { alex: {}, sam: { garage: 3 } };
    const a = rankListings(input).find((x) => x.listingId === "A")!;
    expect(a.scores.alex).toBeNull();
    expect(a.combined).toBe(1);
  });
});
