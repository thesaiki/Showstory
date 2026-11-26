/**
 * Orders a day's booked showings and checks they are reachable in time.
 * Realtors book with their own tool, so the time slots are fixed: we order by start time
 * and warn when the drive between two houses won't fit the gap.
 */
export interface BookedShowing {
  id: string;
  listingId: string;
  startsAt: string; // ISO with offset
  endsAt: string;
}

export interface RouteStop extends BookedShowing {
  position: number;
  driveMinutesFromPrevious: number | null;
  slackMinutes: number | null;
  warning: "overlap" | "tight" | "late" | null;
}

/** Minutes of driving between two listings; null when unknown. */
export type DriveTime = (fromListingId: string, toListingId: string) => number | null;

/** Margin a realtor needs to park, open the lockbox and walk up. */
export const TIGHT_MARGIN_MIN = 5;

export function orderDay(showings: BookedShowing[], drive: DriveTime): RouteStop[] {
  const sorted = [...showings].sort(
    (a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id),
  );
  return sorted.map((s, i) => {
    const prev = sorted[i - 1];
    if (!prev) return { ...s, position: 1, driveMinutesFromPrevious: null, slackMinutes: null, warning: null };
    const gap = (Date.parse(s.startsAt) - Date.parse(prev.endsAt)) / 60_000;
    const d = drive(prev.listingId, s.listingId);
    let warning: RouteStop["warning"] = null;
    if (gap < 0) warning = "overlap";
    else if (d !== null && d > gap) warning = "late";
    else if (d !== null && gap - d < TIGHT_MARGIN_MIN) warning = "tight";
    return {
      ...s,
      position: i + 1,
      driveMinutesFromPrevious: d,
      slackMinutes: d === null ? null : Math.round(gap - d),
      warning,
    };
  });
}
