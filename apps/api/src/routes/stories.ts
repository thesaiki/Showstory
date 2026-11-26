import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { uuidv7 } from "@showstory/domain";
import { randomToken, requireUser, sha256 } from "../auth.js";
import { memberRole, requireRealtor, storyOf } from "../access.js";
import { HttpError, forbidden, notFound } from "../errors.js";
import { idempotent } from "../idempotency.js";
import { CONSENT, CONSENT_SHA256 } from "../services.js";
import type { Deps } from "../app.js";

const INVITE_TTL_DAYS = 14;
const INVITE_RESEND_MIN = 10;
const cents = z.number().int().nonnegative().max(1e12);

export async function storyRoutes(app: FastifyInstance, deps: Deps) {
  const { db } = deps;

  app.post("/realtors/me", async (req, reply) => {
    const userId = requireUser(req);
    const body = z.object({ brokerageName: z.string().min(1).max(200), recoRegistrationNo: z.string().max(40).optional() }).parse(req.body);
    return idempotent(db, req, reply, userId, async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO realtor (id, user_id, brokerage_name, reco_registration_no) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id) DO UPDATE SET brokerage_name = EXCLUDED.brokerage_name, reco_registration_no = EXCLUDED.reco_registration_no
         RETURNING id, brokerage_name AS "brokerageName", subscription_status AS "subscriptionStatus"`,
        [uuidv7(), userId, body.brokerageName, body.recoRegistrationNo ?? null],
      );
      return { status: 200, body: rows[0] };
    });
  });

  app.post("/stories", async (req, reply) => {
    const userId = requireUser(req);
    const body = z.object({ title: z.string().min(1).max(200), maxPriceCents: cents.nullable().optional() }).parse(req.body);
    return idempotent(db, req, reply, userId, async (tx) => {
      const r = await tx.query("SELECT id, subscription_status FROM realtor WHERE user_id = $1", [userId]);
      const realtor = r.rows[0];
      if (!realtor) throw forbidden("Only realtors can create stories");
      if (!["trialing", "active"].includes(realtor.subscription_status)) throw new HttpError(402, "subscription_required", "Subscription inactive");
      const id = uuidv7();
      await tx.query("INSERT INTO story (id, realtor_id, title, max_price_cents) VALUES ($1, $2, $3, $4)", [id, realtor.id, body.title, body.maxPriceCents ?? null]);
      await tx.query("INSERT INTO story_member (story_id, user_id, role) VALUES ($1, $2, 'realtor')", [id, userId]);
      await tx.query("INSERT INTO audit_log (actor_user_id, story_id, action) VALUES ($1, $2, 'story.create')", [userId, id]);
      return { status: 201, body: { id, title: body.title, maxPriceCents: body.maxPriceCents ?? null } };
    });
  });

  app.get("/stories", async (req) => {
    const userId = requireUser(req);
    const { rows } = await db.query(
      `SELECT s.id, s.title, s.status, s.max_price_cents AS "maxPriceCents", m.role,
              (SELECT count(*) FROM listing l WHERE l.story_id = s.id AND l.status = 'shared')::int AS "listingCount",
              (SELECT count(*) FROM story_member b WHERE b.story_id = s.id AND b.role = 'buyer' AND b.removed_at IS NULL)::int AS "buyerCount"
         FROM story s JOIN story_member m ON m.story_id = s.id
        WHERE m.user_id = $1 AND m.removed_at IS NULL
        ORDER BY s.created_at DESC`,
      [userId],
    );
    return { stories: rows };
  });

  app.get("/stories/:id", async (req) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const role = await memberRole(db, id, userId);
    const s = await db.query(`SELECT id, title, status, max_price_cents AS "maxPriceCents", jurisdiction_code AS "jurisdictionCode", version FROM story WHERE id = $1`, [id]);
    const members = await db.query(
      `SELECT u.id AS "userId", u.display_name AS "displayName", m.role FROM story_member m JOIN app_user u ON u.id = m.user_id
        WHERE m.story_id = $1 AND m.removed_at IS NULL ORDER BY m.joined_at`,
      [id],
    );
    return { ...s.rows[0], role, members: members.rows };
  });

  app.patch("/stories/:id", async (req, reply) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ title: z.string().min(1).max(200).optional(), maxPriceCents: cents.nullable().optional() }).parse(req.body);
    return idempotent(db, req, reply, userId, async (tx) => {
      // Buyers may change the household max price; only the realtor renames.
      const role = await memberRole(tx, id, userId);
      if (body.title !== undefined && role !== "realtor") throw forbidden("Only the realtor can rename a story");
      const { rows } = await tx.query(
        `UPDATE story SET title = COALESCE($2, title),
                          max_price_cents = CASE WHEN $3::boolean THEN $4 ELSE max_price_cents END,
                          version = version + 1
          WHERE id = $1 RETURNING id, title, max_price_cents AS "maxPriceCents", version`,
        [id, body.title ?? null, body.maxPriceCents !== undefined, body.maxPriceCents ?? null],
      );
      return { status: 200, body: rows[0] };
    });
  });

  // Phase 2 idempotency row #5: (story_id, email) is unique; repeat returns the same invite.
  app.post("/stories/:id/invitations", async (req, reply) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { email } = z.object({ email: z.string().email().max(254) }).parse(req.body);
    return idempotent(db, req, reply, userId, async (tx) => {
      await requireRealtor(tx, id, userId);
      const token = randomToken();
      const ins = await tx.query(
        `INSERT INTO invitation (id, story_id, email, token_sha256, expires_at)
         VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))
         ON CONFLICT (story_id, email) DO NOTHING RETURNING id`,
        [uuidv7(), id, email, sha256(token), INVITE_TTL_DAYS],
      );
      let inviteId: string;
      let send = false;
      let sendToken = token;
      if (ins.rows[0]) {
        inviteId = ins.rows[0].id;
        send = true;
      } else {
        // Existing invite: issue a fresh token and resend, at most once per 10 minutes.
        const upd = await tx.query(
          `UPDATE invitation SET token_sha256 = $3, last_sent_at = now(), expires_at = now() + make_interval(days => $4)
            WHERE story_id = $1 AND email = $2 AND accepted_at IS NULL
              AND last_sent_at < now() - make_interval(mins => $5)
            RETURNING id`,
          [id, email, sha256(token), INVITE_TTL_DAYS, INVITE_RESEND_MIN],
        );
        const cur = await tx.query("SELECT id, accepted_at FROM invitation WHERE story_id = $1 AND email = $2", [id, email]);
        inviteId = cur.rows[0].id;
        send = Boolean(upd.rows[0]);
        if (!send) sendToken = "";
      }
      if (send) {
        const title = (await tx.query("SELECT title FROM story WHERE id = $1", [id])).rows[0].title;
        await deps.mailer.send({
          to: email,
          subject: `You're invited to "${title}" on ShowingStory`,
          text: `Your realtor invited you to a home search story. Join: ${deps.appUrl}/invite/${sendToken}`,
          dedupeKey: `invite:${inviteId}:${sha256(sendToken).slice(0, 12)}`,
        });
      }
      return { status: 201, body: { id: inviteId, email, emailSent: send } };
    });
  });

  app.get("/consent", async () => ({ ...CONSENT, sha256: CONSENT_SHA256 }));

  app.post("/invitations/:token/accept", async (req, reply) => {
    const userId = requireUser(req);
    const { token } = z.object({ token: z.string().min(20) }).parse(req.params);
    const body = z.object({ consentVersion: z.string(), consentSha256: z.string(), displayName: z.string().min(1).max(80).optional() }).parse(req.body);
    if (body.consentVersion !== CONSENT.version || body.consentSha256 !== CONSENT_SHA256)
      throw new HttpError(409, "consent_outdated", "Please review the current consent text", { consent: { ...CONSENT, sha256: CONSENT_SHA256 } });
    return idempotent(db, req, reply, userId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT i.id, i.story_id, i.email, i.accepted_by, i.expires_at > now() AS live, u.email AS user_email
           FROM invitation i, app_user u WHERE i.token_sha256 = $1 AND u.id = $2 FOR UPDATE OF i`,
        [sha256(token), userId],
      );
      const inv = rows[0];
      if (!inv) throw notFound("Invitation");
      if (inv.accepted_by && inv.accepted_by !== userId) throw new HttpError(410, "invitation_used", "This invitation was already used");
      if (!inv.live && !inv.accepted_by) throw new HttpError(410, "invitation_expired", "Ask your realtor for a new invitation");
      if (String(inv.email).toLowerCase() !== String(inv.user_email).toLowerCase()) throw forbidden("Sign in with the email address that was invited");
      await tx.query("UPDATE invitation SET accepted_at = COALESCE(accepted_at, now()), accepted_by = $2 WHERE id = $1", [inv.id, userId]);
      await tx.query(
        `INSERT INTO story_member (story_id, user_id, role) VALUES ($1, $2, 'buyer')
         ON CONFLICT (story_id, user_id) DO UPDATE SET removed_at = NULL`,
        [inv.story_id, userId],
      );
      await tx.query(
        `INSERT INTO consent (id, user_id, story_id, purpose, text_version, text_sha256)
         SELECT $1, $2, $3, $4, $5, $6
          WHERE NOT EXISTS (SELECT 1 FROM consent WHERE user_id = $2 AND story_id = $3 AND text_version = $5 AND revoked_at IS NULL)`,
        [uuidv7(), userId, inv.story_id, CONSENT.purpose, CONSENT.version, CONSENT_SHA256],
      );
      if (body.displayName) await tx.query("UPDATE app_user SET display_name = $2 WHERE id = $1", [userId, body.displayName]);
      await tx.query("INSERT INTO audit_log (actor_user_id, story_id, action) VALUES ($1, $2, 'consent.grant')", [userId, inv.story_id]);
      return { status: 200, body: { storyId: inv.story_id } };
    });
  });

  app.post("/stories/:id/showings", async (req, reply) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({ id: z.string().uuid().optional(), listingId: z.string().uuid(), startsAt: z.string().datetime({ offset: true }), endsAt: z.string().datetime({ offset: true }) })
      .refine((b) => Date.parse(b.endsAt) > Date.parse(b.startsAt), "endsAt must be after startsAt")
      .parse(req.body);
    return idempotent(db, req, reply, userId, async (tx) => {
      await requireRealtor(tx, id, userId);
      if ((await storyOf(tx, "listing", body.listingId)) !== id) throw notFound("Listing");
      const showingId = body.id ?? uuidv7();
      const { rows } = await tx.query(
        `INSERT INTO showing (id, story_id, listing_id, starts_at, ends_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [showingId, id, body.listingId, body.startsAt, body.endsAt],
      );
      return { status: rows[0] ? 201 : 200, body: { id: showingId } };
    });
  });

  app.patch("/showings/:id", async (req, reply) => {
    const userId = requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({ startsAt: z.string().datetime({ offset: true }).optional(), endsAt: z.string().datetime({ offset: true }).optional(), status: z.enum(["booked", "done", "cancelled"]).optional() })
      .parse(req.body);
    return idempotent(db, req, reply, userId, async (tx) => {
      await requireRealtor(tx, await storyOf(tx, "showing", id), userId);
      const { rows } = await tx.query(
        `UPDATE showing SET starts_at = COALESCE($2, starts_at), ends_at = COALESCE($3, ends_at), status = COALESCE($4, status), version = version + 1
          WHERE id = $1 RETURNING id, starts_at AS "startsAt", ends_at AS "endsAt", status, version`,
        [id, body.startsAt ?? null, body.endsAt ?? null, body.status ?? null],
      );
      return { status: 200, body: rows[0] };
    });
  });
}

