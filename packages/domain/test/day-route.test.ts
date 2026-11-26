import { describe, expect, it } from "vitest";
import { orderDay } from "../src/day-route.js";

const s = (id: string, start: string, end: string) => ({
  id,
  listingId: `L${id}`,
  startsAt: `2026-12-05T${start}:00-05:00`,
  endsAt: `2026-12-05T${end}:00-05:00`,
});

describe("orderDay", () => {
  it("orders by start time regardless of input order", () => {
    const r = orderDay([s("b", "11:00", "11:30"), s("a", "10:00", "10:30")], () => 10);
    expect(r.map((x) => [x.id, x.position])).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
  });

  it("warns 'late' when the drive is longer than the gap", () => {
    const r = orderDay([s("a", "10:00", "10:30"), s("b", "10:45", "11:15")], () => 25);
    expect(r[1]!.warning).toBe("late");
    expect(r[1]!.slackMinutes).toBe(-10);
  });

  it("warns 'tight' when less than 5 minutes spare", () => {
    const r = orderDay([s("a", "10:00", "10:30"), s("b", "10:45", "11:15")], () => 12);
    expect(r[1]!.warning).toBe("tight");
  });

  it("warns 'overlap' when slots overlap", () => {
    const r = orderDay([s("a", "10:00", "10:30"), s("b", "10:15", "10:45")], () => 5);
    expect(r[1]!.warning).toBe("overlap");
  });

  it("still orders when drive times are unknown", () => {
    const r = orderDay([s("a", "10:00", "10:30"), s("b", "11:00", "11:30")], () => null);
    expect(r[1]!.warning).toBeNull();
    expect(r[1]!.driveMinutesFromPrevious).toBeNull();
  });
});
