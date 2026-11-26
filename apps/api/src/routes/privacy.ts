import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth.js";
import { withTx } from "../db.js";
import type { Deps } from "../app.js";

/**
 * PIPEDA access and deletion.
 * Access: everything we hold about the caller, as JSON (PIPEDA s. 8(3) allows 30 days;
 * we answer immediately).
 * Erasure: idempotency row #14, key erase:{user_id}, kept permanently as a minimal record.
 */
export async function privacyRoutes(app: FastifyInstance, deps: Deps) {
  const { db } = deps;

  app.get("/me", async (req) => {
    const userId = requireUser(req);
    const u = (await db.query("SELECT id, email, display_name FROM app_user WHERE id = $1", [userId])).rows[0];
    const r = (await db.query("SELECT brokerage_name, subscription_status FROM realtor WHERE user_id = $1", [userId])).rows[0];
    return {
      userId,
      email: u?.email ?? null,
      displayName: u?.display_name ?? null,
      realtor: r ? { brokerageName: r.brokerage_name, subscriptionStatus: r.subscription_status } : null,
    };
  });

  app.get("/me/data-export", async (req, reply) => {
    const userId = requireUser(req);
    const one = async (sql: string) => (await db.query(sql, [userId])).rows;
    const data = {
      exportedAt: new Date().toISOString(),
      user: (await one("SELECT id, email, display_name, locale, created_at FROM app_user WHERE id = $1"))[0],
      realtor: (await one("SELECT brokerage_name, reco_registration_no, subscription_status, created_at FROM realtor WHERE user_id = $1"))[0] ?? null,
      memberships: await one("SELECT story_id, role, joined_at, removed_at FROM story_member WHERE user_id = $1"),
      consents: await one("SELECT story_id, purpose, text_version, text_sha256, granted_at, revoked_at FROM consent WHERE user_id = $1"),
      criteriaCreated: await one("SELECT id, story_id, kind, label, rule, deleted_at FROM criterion WHERE created_by = $1"),
      weights: await one("SELECT criterion_id, story_id, weight FROM criterion_weight WHERE user_id = $1"),
      votes: await one("SELECT listing_id, story_id, state, updated_at FROM shortlist_vote WHERE user_id = $1"),
      captures: await one("SELECT id, showing_id, story_id, overall_rating, summary_comment, started_at, completed_at FROM capture WHERE user_id = $1"),
      captureItems: await one("SELECT capture_id, criterion_id, met, rating, comment FROM capture_item WHERE user_id = $1"),
      media: await one("SELECT id, capture_id, kind, room_tag, sha256, bytes, created_at FROM media WHERE user_id = $1"),
      transcripts: await one("SELECT t.media_id, t.model_id, t.text FROM transcript t JOIN media m ON m.id = t.media_id WHERE m.user_id = $1"),
    };
    reply.header("content-disposition", 'attachment; filename="showingstory-my-data.json"');
    return data;
  });

  app.post("/me/erase", async (req, reply) => {
    const userId = requireUser(req);
    const result = await withTx(db, async (tx) => {
      const claim = await tx.query(
        "INSERT INTO erasure_request (user_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING user_id",
        [userId],
      );
      if (!claim.rowCount) {
        const cur = (await tx.query("SELECT requested_at, completed_at, report FROM erasure_request WHERE user_id = $1", [userId])).rows[0];
        return { replay: true, ...cur, objectKeys: [] as string[] };
      }
      const realtor = (await tx.query("SELECT 1 FROM realtor WHERE user_id = $1", [userId])).rowCount;
      const objectKeys: string[] = (await tx.query("SELECT object_key FROM media WHERE user_id = $1", [userId])).rows.map((r) => r.object_key);
      const count = async (sql: string) => (await tx.query(sql, [userId])).rowCount ?? 0;
      const report = {
        media: await count("DELETE FROM media WHERE user_id = $1"),
        captureItems: await count("DELETE FROM capture_item WHERE user_id = $1"),
        captures: await count("DELETE FROM capture WHERE user_id = $1"),
        weights: await count("DELETE FROM criterion_weight WHERE user_id = $1"),
        votes: await count("DELETE FROM shortlist_vote WHERE user_id = $1"),
        memberships: await count("UPDATE story_member SET removed_at = COALESCE(removed_at, now()) WHERE user_id = $1"),
        refreshTokens: await count("DELETE FROM refresh_token WHERE user_id = $1"),
        // Realtors keep their stories' shared listings (business records); their identity is removed.
        realtorAccount: Boolean(realtor),
      };
      // Consent records are kept, without the email, as proof of what was agreed and when.
      await tx.query("UPDATE app_user SET email = NULL, display_name = NULL, erased_at = now() WHERE id = $1", [userId]);
      await tx.query("UPDATE erasure_request SET completed_at = now(), report = $2 WHERE user_id = $1", [userId, JSON.stringify(report)]);
      await tx.query("INSERT INTO audit_log (actor_user_id, action) VALUES ($1, 'user.erase')", [userId]);
      return { replay: false, completed_at: new Date().toISOString(), report, objectKeys };
    });
    // Files go after the commit; if this fails the orphan sweeper removes them.
    for (const k of result.objectKeys) await deps.blobs.delete(k).catch(() => {});
    reply.code(result.replay ? 200 : 202);
    return { status: "erased", completedAt: result.completed_at, report: result.report, replayed: result.replay };
  });
}
