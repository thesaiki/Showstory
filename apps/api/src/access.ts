import type { Db, Tx } from "./db.js";
import { forbidden, notFound } from "./errors.js";

export type Role = "realtor" | "buyer";

/** Returns the caller's role in a story. Buyers must have consented; removed members have no access. */
export async function memberRole(q: Db | Tx, storyId: string, userId: string): Promise<Role> {
  const { rows } = await q.query(
    `SELECT m.role,
            EXISTS (SELECT 1 FROM consent c WHERE c.story_id = m.story_id AND c.user_id = m.user_id AND c.revoked_at IS NULL) AS consented
       FROM story_member m
      WHERE m.story_id = $1 AND m.user_id = $2 AND m.removed_at IS NULL`,
    [storyId, userId],
  );
  const r = rows[0];
  if (!r) throw notFound("Story");
  if (r.role === "buyer" && !r.consented) throw forbidden("Consent required");
  return r.role;
}

export async function requireRealtor(q: Db | Tx, storyId: string, userId: string): Promise<void> {
  if ((await memberRole(q, storyId, userId)) !== "realtor") throw forbidden("Only the realtor can do this");
}

export async function requireBuyer(q: Db | Tx, storyId: string, userId: string): Promise<void> {
  if ((await memberRole(q, storyId, userId)) !== "buyer") throw forbidden("Only buyers can do this");
}

export async function storyOf(q: Db | Tx, table: "listing" | "showing" | "capture" | "criterion", id: string): Promise<string> {
  const { rows } = await q.query(`SELECT story_id FROM ${table} WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound(table);
  return rows[0].story_id;
}
