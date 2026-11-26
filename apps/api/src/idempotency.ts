import type { FastifyReply, FastifyRequest } from "fastify";
import { sha256 } from "./auth.js";
import { withTx, type Db, type Tx } from "./db.js";
import { HttpError, badRequest, conflict } from "./errors.js";

/**
 * Idempotency for mutating REST calls (Phase 2 table, row #1), following the IETF
 * Idempotency-Key header draft.
 *
 *   key      Idempotency-Key header (client UUIDv7), scoped to user + method + route
 *   stored   idempotency_record, marked done IN THE SAME TRANSACTION as the business write
 *   TTL      24 h (expires_at; swept by a job)
 *   repeat   same body  -> stored response replayed, header Idempotent-Replayed: true
 *            other body -> 422
 *            still running -> 409 + Retry-After
 *
 * A record left in_flight by a crashed process is taken over after IN_FLIGHT_STALE_SEC.
 */
export const IN_FLIGHT_STALE_SEC = 60;
const KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;

export interface Outcome {
  status: number;
  body: unknown;
}

export async function idempotent(
  db: Db,
  req: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  handler: (tx: Tx) => Promise<Outcome>,
): Promise<unknown> {
  const key = req.headers["idempotency-key"];
  if (typeof key !== "string" || !KEY_RE.test(key)) throw badRequest("Idempotency-Key header (16–128 url-safe chars) is required");
  const scope = `${userId}:${req.method}:${req.routeOptions.url}`;
  const hash = sha256(JSON.stringify({ params: req.params, query: req.query, body: req.body ?? null }));

  // Claim the key (own short transaction so a concurrent duplicate sees it straight away).
  const claim = await db.query(
    `INSERT INTO idempotency_record (scope, key, request_sha256, state)
     VALUES ($1, $2, $3, 'in_flight')
     ON CONFLICT (scope, key) DO UPDATE
       SET created_at = now(), request_sha256 = EXCLUDED.request_sha256
       WHERE idempotency_record.state = 'in_flight'
         AND idempotency_record.request_sha256 = EXCLUDED.request_sha256
         AND idempotency_record.created_at < now() - make_interval(secs => $4)
     RETURNING key`,
    [scope, key, hash, IN_FLIGHT_STALE_SEC],
  );

  if (!claim.rowCount) {
    const { rows } = await db.query(
      "SELECT request_sha256, state, status_code, response FROM idempotency_record WHERE scope = $1 AND key = $2",
      [scope, key],
    );
    const rec = rows[0];
    if (!rec) throw conflict("idempotency_retry", "Retry the request");
    if (rec.request_sha256 !== hash)
      throw new HttpError(422, "idempotency_key_reused", "This Idempotency-Key was used with a different request");
    if (rec.state === "in_flight") {
      reply.header("Retry-After", "1");
      throw conflict("idempotency_in_flight", "The original request is still being processed");
    }
    reply.header("Idempotent-Replayed", "true");
    reply.code(rec.status_code);
    return rec.response;
  }

  try {
    const out = await withTx(db, async (tx) => {
      const o = await handler(tx);
      await tx.query(
        "UPDATE idempotency_record SET state = 'done', status_code = $3, response = $4 WHERE scope = $1 AND key = $2",
        [scope, key, o.status, JSON.stringify(o.body ?? null)],
      );
      return o;
    });
    reply.code(out.status);
    return out.body;
  } catch (e) {
    // Failed requests are not remembered, so the client may retry with the same key.
    await db.query("DELETE FROM idempotency_record WHERE scope = $1 AND key = $2 AND state = 'in_flight'", [scope, key]);
    throw e;
  }
}
