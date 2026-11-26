import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { addressKey, dollars, parseListingUrl, parsePastedListing, quoteLtt, uuidv7 } from "@showstory/domain";
import { requireUser } from "../auth.js";
import { memberRole, requireRealtor, storyOf } from "../access.js";
import { badRequest, notFound } from "../errors.js";
import { idempotent } from "../idempotency.js";
import type { Deps } from "../app.js";

const cents = z.number().int().nonnegative().max(1e12);

export const ListingFields = z.object({
  id: z.string().uuid().optional(),
  source: z.enum(["paste", "url", "manual"]),
  sourceUrl: z.string().url().max(2000).nullable().optional(),
  sourceRef: z.string().max(100).nullable().optional(),
  mlsNumber: z.string().regex(/^[A-Z]\d{7,8}$/).nullable().optional(),
  addressLine: z.string().min(3).max(200),
  municipality: z.string().max(100).nullable().optional(),
  postalCode: z.string().max(10).nullable().optional(),
  lat: z.number().min(41).max(57).nullable().optional(),
  lon: z.number().min(-96).max(-74).nullable().optional(),
  priceCents: cents.nullable().optional(),
  propertyType: z.string().max(60).nullable().optional(),
  beds: z.number().int().min(0).max(30).nullable().optional(),
  bedsPlus: z.number().int().min(0).max(10).nullable().optional(),
  baths: z.number().min(0).max(30).nullable().optional(),
  sqftRange: z.string().max(20).nullable().optional(),
  lotFrontageFt: z.number().positive().max(10000).nullable().optional(),
  lotDepthFt: z.number().positive().max(10000).nullable().optional(),
  taxesAnnualCents: cents.nullable().optional(),
  taxesYear: z.number().int().min(2000).max(2100).nullable().optional(),
  condoFeeMonthlyCents: cents.nullable().optional(),
  parkingSpaces: z.number().int().min(0).max(50).nullable().optional(),
  garage: z.boolean().nullable().optional(),
  basement: z.string().max(100).nullable().optional(),
  basementSecondUnit: z.string().max(200).nullable().optional(),
});
type ListingInput = z.infer<typeof ListingFields>;

const LISTING_COLS = `id, story_id AS "storyId", source, source_url AS "sourceUrl", mls_number AS "mlsNumber",
  address_line AS "addressLine", municipality, postal_code AS "postalCode",
  ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lon,
  price_cents AS "priceCents", property_type AS "propertyType", beds, beds_plus AS "bedsPlus", baths,
  sqft_range AS "sqftRange", lot_frontage_ft AS "lotFrontageFt", lot_depth_ft AS "lotDepthFt",
  taxes_annual_cents AS "taxesAnnualCents", taxes_year AS "taxesYear", condo_fee_monthly_cents AS "condoFeeMonthlyCents",
  parking_spaces AS "parkingSpaces", garage, basement, basement_second_unit AS "basementSecondUnit",
  status, version, shared_at AS "sharedAt"`;

export async function listingRoutes(app: FastifyInstance, deps: Deps) {
  const { db } = deps;

  /** Parse only: nothing is stored, nothing is fetched. The realtor reviews the preview, then shares. */
  app.post("/stories/:id/listings/import", async (req) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ text: z.string().max(50_000).optional(), url: z.string().max(2000).optional() }).parse(req.body);
    await requireRealtor(db, id, userId);
    if (body.text) {
      const p = parsePastedListing(body.text);
      return {
        source: "paste",
        preview: {
          mlsNumber: p.mlsNumber,
          addressLine: p.addressLine,
          municipality: p.municipality,
          postalCode: p.postalCode,
          priceCents: p.price,
          propertyType: p.propertyType,
          beds: p.beds,
          bedsPlus: p.bedsPlus,
          baths: p.baths,
          sqftRange: p.sqftRange,
          lotFrontageFt: p.lotFrontageFt,
          lotDepthFt: p.lotDepthFt,
          taxesAnnualCents: p.taxesAnnual,
          taxesYear: p.taxesYear,
          condoFeeMonthlyCents: p.condoFeeMonthly,
          parkingSpaces: p.parkingSpaces,
          garage: p.garage,
          basement: p.basement,
          sourceUrl: p.sourceUrl,
        },
        missing: p.missing,
      };
    }
    if (body.url) {
      const u = parseListingUrl(body.url);
      if (!u.sourceUrl) throw badRequest("Not a valid http(s) link");
      return {
        source: "url",
        preview: { mlsNumber: u.mlsNumber, addressLine: u.addressGuess, sourceUrl: u.sourceUrl, sourceRef: u.realtorCaId },
        missing: ["priceCents", "beds", "baths", "propertyType", ...(u.addressGuess ? [] : ["addressLine"])],
      };
    }
    throw badRequest("Send text or url");
  });

  // Phase 2 idempotency row #4: unique (story, MLS #) and (story, address) catch the same house twice.
  app.post("/stories/:id/listings", async (req, reply) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = ListingFields.parse(req.body);
    return idempotent(db, req, reply, userId, async (tx) => {
      await requireRealtor(tx, id, userId);
      const key = addressKey(body.addressLine, body.municipality);
      const dup = await tx.query(
        `SELECT ${LISTING_COLS} FROM listing WHERE story_id = $1 AND (address_key = $2 OR ($3::text IS NOT NULL AND mls_number = $3))`,
        [id, key, body.mlsNumber ?? null],
      );
      if (dup.rows[0]) return { status: 200, body: { ...dup.rows[0], duplicate: true } };
      const listingId = body.id ?? uuidv7();
      await insertListing(tx, id, listingId, userId, key, body);
      const { rows } = await tx.query(`SELECT ${LISTING_COLS} FROM listing WHERE id = $1`, [listingId]);
      return { status: 201, body: { ...rows[0], duplicate: false } };
    });
  });

  app.get("/stories/:id/listings", async (req) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await memberRole(db, id, userId);
    const { rows } = await db.query(`SELECT ${LISTING_COLS} FROM listing WHERE story_id = $1 ORDER BY shared_at`, [id]);
    return { listings: rows };
  });

  // RECO Bulletin 5.3: the realtor must be able to correct or withdraw promptly.
  app.patch("/listings/:id", async (req, reply) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = ListingFields.omit({ id: true, source: true }).partial().parse(req.body);
    return idempotent(db, req, reply, userId, async (tx) => {
      await requireRealtor(tx, await storyOf(tx, "listing", id), userId);
      const map: Record<string, string> = {
        sourceUrl: "source_url", mlsNumber: "mls_number", addressLine: "address_line", municipality: "municipality",
        postalCode: "postal_code", priceCents: "price_cents", propertyType: "property_type", beds: "beds", bedsPlus: "beds_plus",
        baths: "baths", sqftRange: "sqft_range", lotFrontageFt: "lot_frontage_ft", lotDepthFt: "lot_depth_ft",
        taxesAnnualCents: "taxes_annual_cents", taxesYear: "taxes_year", condoFeeMonthlyCents: "condo_fee_monthly_cents",
        parkingSpaces: "parking_spaces", garage: "garage", basement: "basement", basementSecondUnit: "basement_second_unit",
      };
      const sets: string[] = [];
      const vals: unknown[] = [id];
      for (const [k, col] of Object.entries(map)) {
        if (k in body) {
          vals.push((body as Record<string, unknown>)[k] ?? null);
          sets.push(`${col} = $${vals.length}`);
        }
      }
      if (body.addressLine !== undefined || body.municipality !== undefined) {
        const cur = (await tx.query("SELECT address_line, municipality FROM listing WHERE id = $1", [id])).rows[0];
        vals.push(addressKey(body.addressLine ?? cur.address_line, body.municipality !== undefined ? body.municipality : cur.municipality));
        sets.push(`address_key = $${vals.length}`);
      }
      if (body.lat != null && body.lon != null) {
        vals.push(body.lon, body.lat);
        sets.push(`location = ST_SetSRID(ST_MakePoint($${vals.length - 1}, $${vals.length}), 4326)::geography`);
      }
      if (!sets.length) throw badRequest("Nothing to change");
      await tx.query(`UPDATE listing SET ${sets.join(", ")}, version = version + 1 WHERE id = $1`, vals);
      await tx.query("DELETE FROM listing_insight WHERE listing_id = $1", [id]);
      const { rows } = await tx.query(`SELECT ${LISTING_COLS} FROM listing WHERE id = $1`, [id]);
      return { status: 200, body: rows[0] };
    });
  });

  app.post("/listings/:id/withdraw", async (req, reply) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return idempotent(db, req, reply, userId, async (tx) => {
      await requireRealtor(tx, await storyOf(tx, "listing", id), userId);
      await tx.query("UPDATE listing SET status = 'withdrawn', version = version + 1 WHERE id = $1 AND status <> 'withdrawn'", [id]);
      return { status: 200, body: { id, status: "withdrawn" } };
    });
  });

  /** One-off closing cost and the monthly carrying cost. Price-based only: no personal financial data. */
  app.get("/listings/:id/cost", async (req) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const q = z
      .object({ closingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), firstTimeBuyer: z.enum(["true", "false"]).optional() })
      .parse(req.query);
    await memberRole(db, await storyOf(db, "listing", id), userId);
    const l = (
      await db.query(
        "SELECT price_cents, municipality, property_type, taxes_annual_cents, taxes_year, condo_fee_monthly_cents, sqft_range FROM listing WHERE id = $1",
        [id],
      )
    ).rows[0];
    if (!l?.price_cents) throw badRequest("Listing has no price");
    const closingDate = q.closingDate ?? new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10);
    const inToronto = /^(toronto|etobicoke|north york|scarborough|east york|york)$/i.test(String(l.municipality ?? "").trim());
    const ltt = quoteLtt({ price: l.price_cents, closingDate, inToronto, firstTimeBuyer: q.firstTimeBuyer === "true" });
    const taxMonthly = l.taxes_annual_cents ? Math.round(l.taxes_annual_cents / 12) : null;
    return {
      closingDate,
      inToronto,
      landTransferTax: ltt,
      monthly: {
        propertyTaxCents: taxMonthly,
        propertyTaxSource: taxMonthly === null ? "unknown" : `listing (${l.taxes_year ?? "year not given"})`,
        condoFeeCents: l.condo_fee_monthly_cents ?? null,
        utilitiesCents: estimateUtilities(l.property_type, l.sqft_range),
        utilitiesSource: "estimate by property type and size",
      },
    };
  });
}

async function insertListing(
  tx: { query: (q: string, p: unknown[]) => Promise<unknown> },
  storyId: string,
  id: string,
  userId: string,
  key: string,
  b: ListingInput,
) {
  await tx.query(
    `INSERT INTO listing (id, story_id, source, source_ref, source_url, mls_number, address_line, municipality, postal_code, address_key,
       location, price_cents, property_type, beds, beds_plus, baths, sqft_range, lot_frontage_ft, lot_depth_ft,
       taxes_annual_cents, taxes_year, condo_fee_monthly_cents, parking_spaces, garage, basement, basement_second_unit, shared_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
       CASE WHEN $11::float8 IS NULL OR $12::float8 IS NULL THEN NULL ELSE ST_SetSRID(ST_MakePoint($12, $11), 4326)::geography END,
       $13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28)`,
    [
      id, storyId, b.source, b.sourceRef ?? null, b.sourceUrl ?? null, b.mlsNumber ?? null, b.addressLine, b.municipality ?? null,
      b.postalCode ?? null, key, b.lat ?? null, b.lon ?? null, b.priceCents ?? null, b.propertyType ?? null, b.beds ?? null,
      b.bedsPlus ?? null, b.baths ?? null, b.sqftRange ?? null, b.lotFrontageFt ?? null, b.lotDepthFt ?? null,
      b.taxesAnnualCents ?? null, b.taxesYear ?? null, b.condoFeeMonthlyCents ?? null, b.parkingSpaces ?? null,
      b.garage ?? null, b.basement ?? null, b.basementSecondUnit ?? null, userId,
    ],
  );
}

/**
 * Rough monthly hydro + gas + water. A placeholder heuristic until we load utility rate
 * data; the UI labels it "estimate".
 */
export function estimateUtilities(propertyType: string | null, sqftRange: string | null): number {
  const sqft = sqftRange ? Number(sqftRange.split("-")[0]) || 1500 : 1500;
  const condo = /condo/i.test(propertyType ?? "");
  const base = condo ? 120 : 250;
  const perSqft = condo ? 0.04 : 0.08;
  return dollars(Math.round(base + perSqft * sqft));
}
