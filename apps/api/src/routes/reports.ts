import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { orderDay, rankListings, type CaptureItem, type Criterion, type ListingFacts, type Rating } from "@showstory/domain";
import { requireUser } from "../auth.js";
import { memberRole } from "../access.js";
import type { Db } from "../db.js";
import type { Deps } from "../app.js";

export async function reportRoutes(app: FastifyInstance, deps: Deps) {
  const { db } = deps;

  /** Ranking across every home viewed in the story, optionally limited to showings in a date range. */
  app.get("/stories/:id/ranking", async (req) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const q = z.object({ from: z.string().datetime({ offset: true }).optional(), to: z.string().datetime({ offset: true }).optional() }).parse(req.query);
    await memberRole(db, id, userId);
    return buildRanking(db, id, q.from, q.to);
  });

  /** One day's showings in order, with drive-time warnings and each buyer's summary. */
  app.get("/stories/:id/day", async (req) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { date, tz } = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), tz: z.string().default("America/Toronto") }).parse(req.query);
    await memberRole(db, id, userId);
    const { rows } = await db.query(
      `SELECT s.id, s.listing_id AS "listingId", s.starts_at AS "startsAt", s.ends_at AS "endsAt", s.status, l.address_line AS "addressLine"
         FROM showing s JOIN listing l ON l.id = s.listing_id
        WHERE s.story_id = $1 AND s.status <> 'cancelled' AND (s.starts_at AT TIME ZONE $3)::date = $2::date`,
      [id, date, tz],
    );
    // Drive times come from the insights worker (Routes API); unknown until it has run.
    const insights = await db.query(
      `SELECT listing_id, payload FROM listing_insight WHERE kind = 'drive_matrix' AND listing_id = ANY($1::uuid[])`,
      [rows.map((r) => r.listingId)],
    );
    const matrix = new Map<string, Record<string, number>>(insights.rows.map((r) => [r.listing_id, r.payload]));
    const stops = orderDay(
      rows.map((r) => ({ ...r, startsAt: new Date(r.startsAt).toISOString(), endsAt: new Date(r.endsAt).toISOString() })),
      (a, b) => matrix.get(a)?.[b] ?? null,
    );
    const caps = await db.query(
      `SELECT c.showing_id, c.user_id, u.display_name, c.overall_rating, c.summary_comment
         FROM capture c JOIN app_user u ON u.id = c.user_id WHERE c.showing_id = ANY($1::uuid[])`,
      [rows.map((r) => r.id)],
    );
    return {
      date,
      stops: stops.map((s) => ({
        ...s,
        addressLine: rows.find((r) => r.id === s.id)?.addressLine,
        buyers: caps.rows
          .filter((c) => c.showing_id === s.id)
          .map((c) => ({ userId: c.user_id, displayName: c.display_name, overallRating: c.overall_rating, summary: c.summary_comment })),
      })),
    };
  });

  /** Every capture as CSV (opens in Excel). One row per buyer × home × criterion. */
  app.get("/stories/:id/export.csv", async (req, reply) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await memberRole(db, id, userId);
    const { rows } = await db.query(
      `SELECT s.starts_at, l.address_line, l.mls_number, l.price_cents, u.display_name, u.email, cr.kind, cr.label, ci.met, ci.rating, ci.comment,
              c.overall_rating, c.summary_comment
         FROM capture c
         JOIN showing s ON s.id = c.showing_id
         JOIN listing l ON l.id = s.listing_id
         JOIN app_user u ON u.id = c.user_id
         LEFT JOIN capture_item ci ON ci.capture_id = c.id
         LEFT JOIN criterion cr ON cr.id = ci.criterion_id
        WHERE c.story_id = $1
        ORDER BY s.starts_at, l.address_line, u.display_name, cr.kind, cr.sort_order, cr.label`,
      [id],
    );
    const header = ["showing_start", "address", "mls_number", "price", "buyer", "criterion_type", "criterion", "met", "rating", "comment", "overall_rating", "summary"];
    const lines = [header, ...rows.map((r) => [
      new Date(r.starts_at).toISOString(), r.address_line, r.mls_number, r.price_cents == null ? "" : (r.price_cents / 100).toFixed(2),
      r.display_name ?? r.email, r.kind === "must" ? "must-have" : r.kind === "nice" ? "good-to-have" : "", r.label, r.met == null ? "" : r.met ? "yes" : "no",
      r.rating, r.comment, r.overall_rating, r.summary_comment,
    ])].map((cols) => cols.map(csvCell).join(","));
    reply.header("content-type", "text/csv; charset=utf-8");
    reply.header("content-disposition", `attachment; filename="story-${id}.csv"`);
    // BOM so Excel on Windows reads UTF-8 accents (é, à) correctly.
    return "﻿" + lines.join("\r\n") + "\r\n";
  });
}

/** RFC 4180 quoting, plus a guard against spreadsheet formula injection. */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function buildRanking(db: Db, storyId: string, from?: string, to?: string) {
  const story = (await db.query("SELECT max_price_cents FROM story WHERE id = $1", [storyId])).rows[0];
  const buyers = (await db.query(
    `SELECT u.id, u.display_name FROM story_member m JOIN app_user u ON u.id = m.user_id WHERE m.story_id = $1 AND m.role = 'buyer' AND m.removed_at IS NULL ORDER BY m.joined_at`,
    [storyId],
  )).rows;
  const criteria: Criterion[] = (
    await db.query("SELECT id, kind, label, rule FROM criterion WHERE story_id = $1 AND deleted_at IS NULL ORDER BY sort_order, label", [storyId])
  ).rows;
  const weights: Record<string, Record<string, number>> = {};
  for (const w of (await db.query("SELECT criterion_id, user_id, weight FROM criterion_weight WHERE story_id = $1", [storyId])).rows)
    (weights[w.user_id] ??= {})[w.criterion_id] = w.weight;

  const listings = (
    await db.query(
      `SELECT DISTINCT l.id, l.address_line, l.price_cents, l.property_type, l.beds, l.baths, l.garage, l.parking_spaces, l.sqft_range, l.taxes_annual_cents, l.condo_fee_monthly_cents, l.facts
         FROM listing l JOIN showing s ON s.listing_id = l.id
        WHERE l.story_id = $1 AND l.status = 'shared' AND s.status <> 'cancelled'
          -- viewed = the showing has started, was marked done, or someone captured notes
          AND (s.starts_at <= now() OR s.status = 'done' OR EXISTS (SELECT 1 FROM capture c WHERE c.showing_id = s.id))
          AND ($2::timestamptz IS NULL OR s.starts_at >= $2) AND ($3::timestamptz IS NULL OR s.starts_at < $3)`,
      [storyId, from ?? null, to ?? null],
    )
  ).rows;

  const captures: Record<string, Record<string, CaptureItem[]>> = {};
  const items = await db.query(
    `SELECT s.listing_id, ci.user_id, ci.criterion_id, ci.met, ci.rating
       FROM capture_item ci JOIN capture c ON c.id = ci.capture_id JOIN showing s ON s.id = c.showing_id
      WHERE ci.story_id = $1`,
    [storyId],
  );
  for (const r of items.rows)
    ((captures[r.listing_id] ??= {})[r.user_id] ??= []).push({ criterionId: r.criterion_id, met: r.met, rating: r.rating as Rating | null });

  const facts = (l: Record<string, unknown>): ListingFacts => ({
    price: l.price_cents as number,
    propertyType: l.property_type as string,
    beds: l.beds as number,
    baths: l.baths as number,
    garage: l.garage as boolean,
    parkingSpaces: l.parking_spaces as number,
    sqftMin: l.sqft_range ? Number(String(l.sqft_range).split("-")[0]) : null,
    condoFeeMonthly: l.condo_fee_monthly_cents as number,
    ...(l.facts as ListingFacts),
  });

  const ranked = rankListings({
    maxPrice: story?.max_price_cents ?? null,
    buyers: buyers.map((b) => b.id),
    criteria,
    weights,
    listings: listings.map((l) => ({ id: l.id, price: l.price_cents, facts: facts(l) })),
    captures,
  });
  return {
    buyers: buyers.map((b) => ({ userId: b.id, displayName: b.display_name })),
    homes: ranked.map((r) => ({ ...r, addressLine: listings.find((l) => l.id === r.listingId)?.address_line })),
  };
}
