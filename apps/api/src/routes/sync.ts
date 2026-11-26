import type { FastifyInstance } from "fastify";
import { ZodError, z } from "zod";
import { SYNC_ENTITIES, type MutationAck } from "@showstory/domain";
import { requireUser, sha256 } from "../auth.js";
import { memberRole, requireBuyer, storyOf } from "../access.js";
import { withTx, type Tx } from "../db.js";
import { HttpError, badRequest, forbidden, notFound } from "../errors.js";
import type { Deps } from "../app.js";

const MAX_BATCH = 200;
const PULL_LIMIT = 1000;
const MAX_MEDIA_BYTES = 15 * 1024 * 1024;

const MutationSchema = z.object({
  mutationId: z.string().uuid(),
  entity: z.enum(SYNC_ENTITIES),
  op: z.enum(["upsert", "delete"]),
  entityId: z.string().min(1).max(100),
  baseVersion: z.number().int().nullable(),
  payload: z.record(z.unknown()),
  createdAt: z.string(),
});
type M = z.infer<typeof MutationSchema>;

const rating = z.enum(["bad", "good", "better", "best"]);
const has = (p: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(p, k);

/** Returned to the device instead of applying the write; recorded so replays get the same answer. */
class SyncConflict extends Error {
  constructor(public current: Record<string, unknown>, msg: string) {
    super(msg);
  }
}

export async function syncRoutes(app: FastifyInstance, deps: Deps) {
  const { db } = deps;

  /**
   * Phase 2 idempotency row #2. Each mutation is applied in its own transaction together
   * with its applied_mutation row, so a mutation is either fully applied and recorded or
   * not at all. A replayed mutation_id gets status "duplicate" and the original result.
   * No Idempotency-Key header here: the per-mutation ids are the keys.
   */
  app.post("/sync/push", async (req) => {
    const userId = requireUser(req);
    const body = z.object({ deviceId: z.string().max(100), mutations: z.array(z.unknown()).max(MAX_BATCH) }).parse(req.body);
    const acks: MutationAck[] = [];
    for (const raw of body.mutations) {
      const parsed = MutationSchema.safeParse(raw);
      if (!parsed.success) {
        const id = (raw as { mutationId?: string })?.mutationId ?? "unknown";
        acks.push({ mutationId: String(id), status: "rejected", error: "invalid mutation" });
        continue;
      }
      acks.push(await applyOne(parsed.data, userId));
    }
    return { acks };
  });

  async function applyOne(m: M, userId: string): Promise<MutationAck> {
    try {
      return await withTx(db, async (tx) => {
        const claim = await tx.query(
          `INSERT INTO applied_mutation (user_id, mutation_id, entity, entity_id, result) VALUES ($1, $2, $3, $4, '{}')
           ON CONFLICT DO NOTHING RETURNING mutation_id`,
          [userId, m.mutationId, m.entity, m.entityId],
        );
        if (!claim.rowCount) {
          const prev = await tx.query("SELECT result FROM applied_mutation WHERE user_id = $1 AND mutation_id = $2", [userId, m.mutationId]);
          return { ...(prev.rows[0]?.result ?? {}), mutationId: m.mutationId, status: "duplicate" } as MutationAck;
        }
        let ack: MutationAck;
        try {
          await tx.query("SAVEPOINT apply");
          const version = await APPLY[m.entity](tx, m, userId, deps);
          ack = { mutationId: m.mutationId, status: "applied", ...(version !== undefined ? { version } : {}) };
        } catch (e) {
          if (!(e instanceof SyncConflict)) throw e;
          await tx.query("ROLLBACK TO SAVEPOINT apply");
          ack = { mutationId: m.mutationId, status: "conflict", current: e.current, error: e.message };
        }
        await tx.query("UPDATE applied_mutation SET result = $3 WHERE user_id = $1 AND mutation_id = $2", [userId, m.mutationId, JSON.stringify(ack)]);
        return ack;
      });
    } catch (e) {
      // Not recorded: the same mutation will be judged again if resent.
      if (e instanceof HttpError) return { mutationId: m.mutationId, status: "rejected", error: e.message };
      if (e instanceof ZodError) return { mutationId: m.mutationId, status: "rejected", error: "invalid payload" };
      // Postgres class 22 (data) and 23 (integrity) errors are the client's fault.
      if (/^2[23]/.test((e as { code?: string }).code ?? "")) return { mutationId: m.mutationId, status: "rejected", error: "invalid value" };
      throw e;
    }
  }

  app.get("/sync/pull", async (req) => {
    const userId = requireUser(req);
    const q = z.object({ storyId: z.string().uuid(), cursor: z.coerce.number().int().min(0).default(0) }).parse(req.query);
    const role = await memberRole(db, q.storyId, userId);
    const sid = q.storyId;
    const c = q.cursor;
    const lim = PULL_LIMIT + 1;

    // Shared rows everyone in the story sees; private rows only their owner sees
    // (partners capture independently and compare in the recap, not while touring).
    const queries: Record<string, [string, unknown[]]> = {
      story: [`SELECT id, title, status, max_price_cents AS "maxPriceCents", version, seq FROM story WHERE id = $1 AND seq > $2 ORDER BY seq LIMIT ${lim}`, [sid, c]],
      listings: [
        `SELECT id, mls_number AS "mlsNumber", address_line AS "addressLine", municipality, price_cents AS "priceCents", property_type AS "propertyType",
                beds, beds_plus AS "bedsPlus", baths, taxes_annual_cents AS "taxesAnnualCents", condo_fee_monthly_cents AS "condoFeeMonthlyCents",
                parking_spaces AS "parkingSpaces", garage, source_url AS "sourceUrl", status, version, seq
           FROM listing WHERE story_id = $1 AND seq > $2 ORDER BY seq LIMIT ${lim}`,
        [sid, c],
      ],
      criteria: [
        `SELECT id, kind, label, preset_key AS "presetKey", rule, sort_order AS "sortOrder", deleted_at AS "deletedAt", version, seq
           FROM criterion WHERE story_id = $1 AND seq > $2 ORDER BY seq LIMIT ${lim}`,
        [sid, c],
      ],
      showings: [
        `SELECT id, listing_id AS "listingId", starts_at AS "startsAt", ends_at AS "endsAt", status, version, seq
           FROM showing WHERE story_id = $1 AND seq > $2 ORDER BY seq LIMIT ${lim}`,
        [sid, c],
      ],
      votes: [
        `SELECT listing_id AS "listingId", user_id AS "userId", state, seq FROM shortlist_vote WHERE story_id = $1 AND seq > $2 ORDER BY seq LIMIT ${lim}`,
        [sid, c],
      ],
      myWeights: [
        `SELECT criterion_id AS "criterionId", weight, seq FROM criterion_weight WHERE story_id = $1 AND user_id = $3 AND seq > $2 ORDER BY seq LIMIT ${lim}`,
        [sid, c, userId],
      ],
      myCaptures: [
        `SELECT id, showing_id AS "showingId", overall_rating AS "overallRating", summary_comment AS "summaryComment",
                started_at AS "startedAt", completed_at AS "completedAt", version, seq
           FROM capture WHERE story_id = $1 AND user_id = $3 AND seq > $2 ORDER BY seq LIMIT ${lim}`,
        [sid, c, userId],
      ],
      myCaptureItems: [
        `SELECT capture_id AS "captureId", criterion_id AS "criterionId", met, rating, comment, seq
           FROM capture_item WHERE story_id = $1 AND user_id = $3 AND seq > $2 ORDER BY seq LIMIT ${lim}`,
        [sid, c, userId],
      ],
      myMedia: [
        `SELECT id, capture_id AS "captureId", kind, room_tag AS "roomTag", sha256, bytes, upload_state AS "uploadState", seq
           FROM media WHERE story_id = $1 AND user_id = $3 AND seq > $2 ORDER BY seq LIMIT ${lim}`,
        [sid, c, userId],
      ],
    };

    const results: Record<string, Array<{ seq: number }>> = {};
    for (const [k, [sql, params]] of Object.entries(queries)) results[k] = (await db.query(sql, params)).rows;

    // If any table overflowed, cut every table at the lowest overflow point so no row is skipped.
    let bound = Infinity;
    for (const rows of Object.values(results)) if (rows.length > PULL_LIMIT) bound = Math.min(bound, rows[PULL_LIMIT - 1]!.seq);
    let next = c;
    for (const k of Object.keys(results)) {
      results[k] = results[k]!.filter((r) => r.seq <= bound);
      for (const r of results[k]!) next = Math.max(next, r.seq);
    }
    return { role, cursor: next, hasMore: bound !== Infinity, ...results };
  });

  /** Upload bytes for a media row created through sync. Idempotency row #6: id + sha256. */
  app.put("/media/:id/content", async (req, reply) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const data = req.body;
    if (!Buffer.isBuffer(data) || !data.length) throw badRequest("Send the file bytes");
    if (data.length > MAX_MEDIA_BYTES) throw new HttpError(413, "too_large", "File too large");
    const { rows } = await db.query("SELECT user_id, object_key, sha256, bytes, upload_state FROM media WHERE id = $1", [id]);
    const m = rows[0];
    if (!m) throw notFound("Media");
    if (m.user_id !== userId) throw forbidden();
    if (sha256(data) !== m.sha256 || data.length !== m.bytes) throw new HttpError(409, "checksum_mismatch", "File does not match the declared sha256/size");
    if (m.upload_state === "stored") return reply.code(200).send({ id, uploadState: "stored", replayed: true });
    await deps.blobs.put(m.object_key, data);
    await db.query("UPDATE media SET upload_state = 'stored' WHERE id = $1", [id]);
    return reply.code(201).send({ id, uploadState: "stored" });
  });
}

type Applier = (tx: Tx, m: M, userId: string, deps: Deps) => Promise<number | undefined>;

const APPLY: Record<M["entity"], Applier> = {
  async capture(tx, m, userId) {
    const p = z
      .object({
        showingId: z.string().uuid(),
        overallRating: rating.nullable().optional(),
        summaryComment: z.string().max(5000).nullable().optional(),
        startedAt: z.string().datetime({ offset: true }).nullable().optional(),
        completedAt: z.string().datetime({ offset: true }).nullable().optional(),
      })
      .parse(m.payload);
    const storyId = await storyOf(tx, "showing", p.showingId);
    await requireBuyer(tx, storyId, userId);
    const id = z.string().uuid().parse(m.entityId);
    if (m.op === "delete") throw badRequest("Captures are not deleted; clear their fields instead");
    const other = await tx.query("SELECT id, user_id FROM capture WHERE (showing_id = $1 AND user_id = $2) OR id = $3", [p.showingId, userId, id]);
    for (const r of other.rows) {
      if (r.user_id !== userId) throw forbidden();
      if (r.id !== id) throw new SyncConflict({ id: r.id }, "You already have a capture for this showing");
    }
    const { rows } = await tx.query(
      `INSERT INTO capture (id, showing_id, story_id, user_id, overall_rating, summary_comment, started_at, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET
         overall_rating = CASE WHEN $9 THEN EXCLUDED.overall_rating ELSE capture.overall_rating END,
         summary_comment = CASE WHEN $10 THEN EXCLUDED.summary_comment ELSE capture.summary_comment END,
         started_at = COALESCE(capture.started_at, EXCLUDED.started_at),
         completed_at = CASE WHEN $11 THEN EXCLUDED.completed_at ELSE capture.completed_at END,
         version = capture.version + 1
       RETURNING version`,
      [id, p.showingId, storyId, userId, p.overallRating ?? null, p.summaryComment ?? null, p.startedAt ?? null, p.completedAt ?? null,
        has(m.payload, "overallRating"), has(m.payload, "summaryComment"), has(m.payload, "completedAt")],
    );
    return rows[0].version;
  },

  async capture_item(tx, m, userId) {
    const p = z
      .object({ captureId: z.string().uuid(), criterionId: z.string().uuid(), met: z.boolean().nullable().optional(), rating: rating.nullable().optional(), comment: z.string().max(5000).nullable().optional() })
      .parse(m.payload);
    if (m.entityId !== `${p.captureId}:${p.criterionId}`) throw badRequest("entityId must be captureId:criterionId");
    const cap = (await tx.query("SELECT story_id, user_id FROM capture WHERE id = $1", [p.captureId])).rows[0];
    if (!cap) throw notFound("Capture");
    if (cap.user_id !== userId) throw forbidden();
    await requireBuyer(tx, cap.story_id, userId);
    const cr = (await tx.query("SELECT story_id FROM criterion WHERE id = $1", [p.criterionId])).rows[0];
    if (!cr || cr.story_id !== cap.story_id) throw notFound("Criterion");
    if (m.op === "delete") {
      await tx.query("DELETE FROM capture_item WHERE capture_id = $1 AND criterion_id = $2", [p.captureId, p.criterionId]);
      return undefined;
    }
    await tx.query(
      `INSERT INTO capture_item (capture_id, criterion_id, story_id, user_id, met, rating, comment) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (capture_id, criterion_id) DO UPDATE SET
         met = CASE WHEN $8 THEN EXCLUDED.met ELSE capture_item.met END,
         rating = CASE WHEN $9 THEN EXCLUDED.rating ELSE capture_item.rating END,
         comment = CASE WHEN $10 THEN EXCLUDED.comment ELSE capture_item.comment END`,
      [p.captureId, p.criterionId, cap.story_id, userId, p.met ?? null, p.rating ?? null, p.comment ?? null,
        has(m.payload, "met"), has(m.payload, "rating"), has(m.payload, "comment")],
    );
    return undefined;
  },

  async media(tx, m, userId) {
    const id = z.string().uuid().parse(m.entityId);
    if (m.op === "delete") {
      const row = (await tx.query("SELECT user_id FROM media WHERE id = $1", [id])).rows[0];
      if (!row) return undefined; // already gone
      if (row.user_id !== userId) throw forbidden();
      // The blob is removed by the orphan sweeper after commit, never inside the transaction:
      // a rolled-back delete must not leave a row pointing at a missing file.
      await tx.query("DELETE FROM media WHERE id = $1", [id]);
      return undefined;
    }
    const p = z
      .object({ captureId: z.string().uuid(), kind: z.enum(["photo", "audio"]), roomTag: z.string().max(40).nullable().optional(), sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: z.number().int().positive().max(MAX_MEDIA_BYTES) })
      .parse(m.payload);
    const cap = (await tx.query("SELECT story_id, user_id FROM capture WHERE id = $1", [p.captureId])).rows[0];
    if (!cap) throw notFound("Capture");
    if (cap.user_id !== userId) throw forbidden();
    const existing = (await tx.query("SELECT sha256, user_id FROM media WHERE id = $1", [id])).rows[0];
    if (existing) {
      if (existing.user_id !== userId) throw forbidden();
      if (existing.sha256 !== p.sha256) throw new SyncConflict({ id, sha256: existing.sha256 }, "Media id reused for a different file");
      await tx.query("UPDATE media SET room_tag = $2 WHERE id = $1", [id, p.roomTag ?? null]);
      return undefined;
    }
    await tx.query(
      `INSERT INTO media (id, capture_id, story_id, user_id, kind, room_tag, object_key, sha256, bytes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, p.captureId, cap.story_id, userId, p.kind, p.roomTag ?? null, `stories/${cap.story_id}/media/${id}`, p.sha256, p.bytes],
    );
    return undefined;
  },

  async shortlist_vote(tx, m, userId) {
    const p = z.object({ listingId: z.string().uuid(), state: z.enum(["want", "maybe", "pass"]) }).parse(m.payload);
    if (m.entityId !== p.listingId) throw badRequest("entityId must be listingId");
    const storyId = await storyOf(tx, "listing", p.listingId);
    await requireBuyer(tx, storyId, userId);
    if (m.op === "delete") {
      await tx.query("DELETE FROM shortlist_vote WHERE listing_id = $1 AND user_id = $2", [p.listingId, userId]);
      return undefined;
    }
    await tx.query(
      `INSERT INTO shortlist_vote (listing_id, user_id, story_id, state) VALUES ($1, $2, $3, $4)
       ON CONFLICT (listing_id, user_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`,
      [p.listingId, userId, storyId, p.state],
    );
    return undefined;
  },

  async criterion(tx, m, userId) {
    const id = z.string().uuid().parse(m.entityId);
    const ruleSchema = z.object({ field: z.string().max(40), op: z.enum([">=", "<=", "==", "!=", "in", "truthy"]), value: z.unknown().optional() });
    const p = z
      .object({ storyId: z.string().uuid(), kind: z.enum(["must", "nice"]), label: z.string().min(1).max(200), presetKey: z.string().max(60).nullable().optional(), rule: ruleSchema.nullable().optional(), sortOrder: z.number().int().optional() })
      .partial({ kind: true, label: true })
      .parse(m.payload);
    await memberRole(tx, p.storyId, userId);
    const cur = (await tx.query("SELECT story_id, version, deleted_at FROM criterion WHERE id = $1", [id])).rows[0];
    if (cur && cur.story_id !== p.storyId) throw forbidden();
    if (m.op === "delete") {
      const r = await tx.query("UPDATE criterion SET deleted_at = COALESCE(deleted_at, now()), version = version + 1 WHERE id = $1 RETURNING version", [id]);
      return r.rows[0]?.version;
    }
    if (cur?.deleted_at) throw new SyncConflict({ id, deletedAt: cur.deleted_at }, "Someone removed this item");
    if (!cur) {
      if (!p.kind || !p.label) throw badRequest("kind and label are required");
      await tx.query(
        `INSERT INTO criterion (id, story_id, kind, label, preset_key, rule, sort_order, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, p.storyId, p.kind, p.label, p.presetKey ?? null, p.rule ? JSON.stringify(p.rule) : null, p.sortOrder ?? 0, userId],
      );
      return 1;
    }
    // Shared row: last writer wins per field.
    const r = await tx.query(
      `UPDATE criterion SET kind = COALESCE($2, kind), label = COALESCE($3, label),
              rule = CASE WHEN $6 THEN $4::jsonb ELSE rule END, sort_order = COALESCE($5, sort_order), version = version + 1
        WHERE id = $1 RETURNING version`,
      [id, p.kind ?? null, p.label ?? null, p.rule ? JSON.stringify(p.rule) : null, p.sortOrder ?? null, has(m.payload, "rule")],
    );
    return r.rows[0].version;
  },

  async criterion_weight(tx, m, userId) {
    const p = z.object({ criterionId: z.string().uuid(), weight: z.number().int().min(0).max(5) }).parse(m.payload);
    if (m.entityId !== p.criterionId) throw badRequest("entityId must be criterionId");
    const cr = (await tx.query("SELECT story_id, kind FROM criterion WHERE id = $1 AND deleted_at IS NULL", [p.criterionId])).rows[0];
    if (!cr) throw notFound("Criterion");
    await requireBuyer(tx, cr.story_id, userId);
    await tx.query(
      `INSERT INTO criterion_weight (criterion_id, user_id, story_id, weight) VALUES ($1, $2, $3, $4)
       ON CONFLICT (criterion_id, user_id) DO UPDATE SET weight = EXCLUDED.weight`,
      [p.criterionId, userId, cr.story_id, p.weight],
    );
    return undefined;
  },
};
