import { describe, expect, it } from "vitest";
import { houseFacing, toCompass8, type LonLat } from "../src/orientation.js";

// A 10 m x 15 m house near Toronto (43.68 N). 1e-4 deg lat ≈ 11.1 m; 1e-4 deg lon ≈ 8.0 m here.
const LAT = 43.68;
const LON = -79.35;
const box = (w = 1.25e-4, h = 1.35e-4): LonLat[] => [
  [LON, LAT],
  [LON + w, LAT],
  [LON + w, LAT + h],
  [LON, LAT + h],
];

describe("houseFacing", () => {
  it("faces south when the road is to the south (bearing from the house outward)", () => {
    const o = houseFacing({ footprint: box(), roadPoint: [LON + 0.6e-4, LAT - 2e-4] });
    expect(o.compass).toBe("S");
    expect(o.bearing).toBe(180);
    expect(o.confidence).toBe("high");
  });

  it("faces east when the road is to the east", () => {
    const o = houseFacing({ footprint: box(), roadPoint: [LON + 4e-4, LAT + 0.7e-4] });
    expect(o.compass).toBe("E");
  });

  it("does not depend on ring winding direction", () => {
    const cw = [...box()].reverse();
    expect(houseFacing({ footprint: cw, roadPoint: [LON + 0.6e-4, LAT - 2e-4] }).compass).toBe("S");
  });

  it("lowers confidence on a corner lot", () => {
    const o = houseFacing({
      footprint: box(),
      roadPoint: [LON + 0.6e-4, LAT - 2e-4],
      secondRoadPoint: [LON + 3e-4, LAT + 0.7e-4],
    });
    expect(o.confidence).toBe("low");
    expect(o.notes.join(" ")).toMatch(/Corner lot/);
  });

  it("lowers confidence when the road sits diagonally off a corner", () => {
    const o = houseFacing({ footprint: box(), roadPoint: [LON + 4e-4, LAT - 4e-4] });
    expect(o.confidence).not.toBe("high");
  });

  it("rejects degenerate footprints", () => {
    expect(() => houseFacing({ footprint: [[LON, LAT]], roadPoint: [LON, LAT - 1e-4] })).toThrow();
  });
});

describe("toCompass8", () => {
  it.each([
    [0, "N"],
    [22, "N"],
    [23, "NE"],
    [180, "S"],
    [337, "NW"],
    [338, "N"],
    [-90, "W"],
  ])("%i° → %s", (b, c) => expect(toCompass8(b)).toBe(c));
});
