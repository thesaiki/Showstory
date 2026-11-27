import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { uuidv7 } from "@showstory/domain";
import { randomToken, sha256, signAccessToken, sixDigitCode } from "../auth.js";
import { withTx } from "../db.js";
import { HttpError, unauthorized } from "../errors.js";
import type { Deps } from "../app.js";

const CODE_TTL_MIN = 10;
const MAX_ATTEMPTS = 5;
const REFRESH_TTL_DAYS = 60;

/**
 * Passwordless sign-in. These routes don't take an Idempotency-Key: asking for a code
 * again replaces the old code, and a code can be redeemed once, so retries are harmless.
 */
export async function authRoutes(app: FastifyInstance, deps: Deps) {
  app.post("/auth/code", async (req) => {
    const { email } = z.object({ email: z.string().email().max(254) }).parse(req.body);
    // Staging only: seeded @showingstory.test accounts get a fixed code, because staging
    // sends no real email. Real addresses always get a random code. Never set in production.
    const code = deps.testLoginCode && isTestAccount(email) ? deps.testLoginCode : sixDigitCode();
    await deps.db.query(
      `INSERT INTO auth_code (email, code_sha256, attempts, expires_at)
       VALUES ($1, $2, 0, now() + make_interval(mins => $3))
       ON CONFLICT (email) DO UPDATE SET code_sha256 = EXCLUDED.code_sha256, attempts = 0, expires_at = EXCLUDED.expires_at`,
      [email, sha256(code), CODE_TTL_MIN],
    );
    await deps.mailer.send({
      to: email,
      subject: "Your ShowingStory sign-in code",
      text: `Your code is ${code}. It expires in ${CODE_TTL_MIN} minutes.`,
      dedupeKey: `auth:${email}:${sha256(code).slice(0, 12)}`,
    });
    // Same answer whether or not the email has an account.
    return { sent: true };
  });

  app.post("/auth/verify", async (req) => {
    const { email, code } = z.object({ email: z.string().email(), code: z.string().regex(/^\d{6}$/) }).parse(req.body);
    return withTx(deps.db, async (tx) => {
      const { rows } = await tx.query(
        "SELECT code_sha256, attempts, expires_at > now() AS live FROM auth_code WHERE email = $1 FOR UPDATE",
        [email],
      );
      const rec = rows[0];
      if (!rec || !rec.live || rec.attempts >= MAX_ATTEMPTS) throw unauthorized();
      if (rec.code_sha256 !== sha256(code)) {
        await tx.query("UPDATE auth_code SET attempts = attempts + 1 WHERE email = $1", [email]);
        // Commit the attempt count even though we refuse.
        await tx.query("COMMIT");
        await tx.query("BEGIN");
        throw unauthorized();
      }
      await tx.query("DELETE FROM auth_code WHERE email = $1", [email]);
      const u = await tx.query(
        `INSERT INTO app_user (id, email) VALUES ($1, $2)
         ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
         RETURNING id, (xmax = 0) AS created`,
        [uuidv7(), email],
      );
      const userId: string = u.rows[0].id;
      return { ...(await issueTokens(tx, userId, deps)), userId, newUser: u.rows[0].created };
    });
  });

  app.post("/auth/refresh", async (req) => {
    const { refreshToken } = z.object({ refreshToken: z.string().min(20) }).parse(req.body);
    return withTx(deps.db, async (tx) => {
      const { rows } = await tx.query(
        `UPDATE refresh_token SET rotated_at = now()
          WHERE token_sha256 = $1 AND rotated_at IS NULL AND expires_at > now()
          RETURNING user_id`,
        [sha256(refreshToken)],
      );
      if (!rows[0]) {
        // A rotated token presented again means it leaked: revoke the whole family.
        const reused = await tx.query("SELECT user_id FROM refresh_token WHERE token_sha256 = $1", [sha256(refreshToken)]);
        if (reused.rows[0]) {
          await tx.query("UPDATE refresh_token SET rotated_at = now() WHERE user_id = $1 AND rotated_at IS NULL", [reused.rows[0].user_id]);
          await tx.query("COMMIT");
          await tx.query("BEGIN");
        }
        throw new HttpError(401, "refresh_invalid", "Sign in again");
      }
      return issueTokens(tx, rows[0].user_id, deps);
    });
  });
}

export const TEST_ACCOUNT_DOMAIN = "@showingstory.test";
export const isTestAccount = (email: string) => email.trim().toLowerCase().endsWith(TEST_ACCOUNT_DOMAIN);

async function issueTokens(tx: { query: (q: string, p: unknown[]) => Promise<unknown> }, userId: string, deps: Deps) {
  const refreshToken = randomToken();
  await tx.query(
    "INSERT INTO refresh_token (token_sha256, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))",
    [sha256(refreshToken), userId, REFRESH_TTL_DAYS],
  );
  return { accessToken: signAccessToken(userId, deps.jwtSecret, deps.now?.() ?? Date.now()), refreshToken };
}
