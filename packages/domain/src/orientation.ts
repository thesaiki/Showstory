/**
 * Which way a house faces, measured FROM THE HOUSE OUTWARD (the direction you look when
 * you stand at the front door and face the street), not the direction you'd look at it
 * from the street.
 *
 * Method: take the building footprint and the nearest point on the frontage road. For
 * every footprint edge, compute its outward normal. The front is the edge whose outward
 * normal points most directly at the road. Its normal's compass bearing is the facing.
 */
export type LonLat = [lon: number, lat: number];

export type Compass8 = "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW";

export interface Orientation {
  /** Degrees clockwise from true north, 0–359. */
  bearing: number;
  compass: Compass8;
  confidence: "high" | "medium" | "low";
  /** Why confidence is not high. */
  notes: string[];
}

const R = 6_371_008.8;
const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

/** Local equirectangular projection to metres around an origin; accurate at house scale. */
function project(p: LonLat, origin: LonLat): [number, number] {
  const x = toRad(p[0] - origin[0]) * Math.cos(toRad(origin[1])) * R;
  const y = toRad(p[1] - origin[1]) * R;
  return [x, y];
}

export function toCompass8(bearing: number): Compass8 {
  const dirs: Compass8[] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return dirs[Math.round((((bearing % 360) + 360) % 360) / 45) % 8]!;
}

/** Bearing of a planar vector (x = east, y = north), degrees clockwise from north. */
const vecBearing = (x: number, y: number) => (toDeg(Math.atan2(x, y)) + 360) % 360;

export function houseFacing(input: {
  footprint: LonLat[]; // ring, first point may or may not repeat at the end
  roadPoint: LonLat; // nearest point on the frontage road
  /** Nearest point on any OTHER named road, if one is close (corner lots). */
  secondRoadPoint?: LonLat;
}): Orientation {
  const ring = closeRing(input.footprint);
  if (ring.length < 4) throw new Error("footprint needs at least 3 distinct points");
  const origin = centroid(ring);
  const pts = ring.map((p) => project(p, origin));
  const ccw = signedArea(pts) > 0;
  const road = project(input.roadPoint, origin);

  let best: { score: number; nx: number; ny: number; len: number } | null = null;
  let second = -Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, y1] = pts[i]!;
    const [x2, y2] = pts[i + 1]!;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 2) continue; // ignore tiny jogs in the footprint
    // outward normal: right-hand normal for CCW rings, left-hand for CW
    const [nx, ny] = ccw ? [dy / len, -dx / len] : [-dy / len, dx / len];
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const tx = road[0] - mx;
    const ty = road[1] - my;
    const tl = Math.hypot(tx, ty) || 1;
    const score = (nx * tx + ny * ty) / tl; // cosine between normal and direction to road
    if (!best || score > best.score) {
      if (best) second = Math.max(second, best.score);
      best = { score, nx, ny, len };
    } else second = Math.max(second, score);
  }
  if (!best) throw new Error("footprint has no usable edges");

  const bearing = Math.round(vecBearing(best.nx, best.ny)) % 360;
  const notes: string[] = [];
  let confidence: Orientation["confidence"] = "high";
  const angleOff = toDeg(Math.acos(Math.min(1, Math.max(-1, best.score))));
  if (angleOff > 35) {
    confidence = "low";
    notes.push("No wall faces the road squarely");
  } else if (angleOff > 20) {
    confidence = "medium";
    notes.push("Front wall is angled to the road");
  }
  if (best.score - second < 0.15) {
    confidence = confidence === "high" ? "medium" : "low";
    notes.push("Two walls face the road almost equally");
  }
  if (input.secondRoadPoint) {
    const r2 = project(input.secondRoadPoint, origin);
    if (Math.hypot(r2[0], r2[1]) < Math.hypot(road[0], road[1]) * 1.5) {
      confidence = "low";
      notes.push("Corner lot: front door may face either road");
    }
  }
  return { bearing, compass: toCompass8(bearing), confidence, notes };
}

function closeRing(r: LonLat[]): LonLat[] {
  const f = r[0];
  const l = r[r.length - 1];
  if (!f || !l) return [];
  return f[0] === l[0] && f[1] === l[1] ? r : [...r, f];
}

function centroid(ring: LonLat[]): LonLat {
  const n = ring.length - 1;
  let x = 0;
  let y = 0;
  for (let i = 0; i < n; i++) {
    x += ring[i]![0];
    y += ring[i]![1];
  }
  return [x / n, y / n];
}

function signedArea(pts: Array<[number, number]>): number {
  let a = 0;
  for (let i = 0; i < pts.length - 1; i++) a += pts[i]![0] * pts[i + 1]![1] - pts[i + 1]![0] * pts[i]![1];
  return a / 2;
}
