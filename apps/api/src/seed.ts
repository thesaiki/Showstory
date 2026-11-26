/**
 * Creates a test realtor, two test buyers and a sample story so the MVP can be tried
 * without a real pilot realtor. Goes through the real API (in-process), so the data
 * passes the same validation, consent and idempotency rules as a real client.
 *
 *   DATABASE_URL=... pnpm --filter @showstory/api seed
 *
 * Safe to run twice: listings dedupe by address and a second run reuses the story.
 * Refuses to run when NODE_ENV=production.
 */
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { uuidv7 } from "@showstory/domain";
import { buildApp } from "./app.js";
import { createPool } from "./db.js";
import { migrate } from "./migrate.js";
import { LocalBlobStore, MemoryMailer, buildConsent } from "./services.js";

export const SEED = {
  realtor: "realtor@showingstory.test",
  buyers: [
    { email: "alex@showingstory.test", name: "Alex" },
    { email: "sam@showingstory.test", name: "Sam" },
  ],
  story: "Alex & Sam (test)",
};

const LISTINGS = [
  { source: "manual", addressLine: "123 Maple Avenue", municipality: "Toronto", postalCode: "M4E 1A1", lat: 43.6797, lon: -79.2958, priceCents: 114_900_000, propertyType: "Detached", beds: 3, bedsPlus: 1, baths: 3, garage: true, parkingSpaces: 2, taxesAnnualCents: 543_210, taxesYear: 2025, mlsNumber: "E12345678" },
  { source: "manual", addressLine: "88 Birch Crescent", municipality: "Toronto", lat: 43.6905, lon: -79.3305, priceCents: 109_500_000, propertyType: "Semi-Detached", beds: 3, baths: 2, garage: false, parkingSpaces: 1, taxesAnnualCents: 498_000, taxesYear: 2025 },
  { source: "manual", addressLine: "55 Ocean Drive Unit 1204", municipality: "Mississauga", lat: 43.5890, lon: -79.6441, priceCents: 68_990_000, propertyType: "Condo Apartment", beds: 2, baths: 2, garage: true, parkingSpaces: 1, condoFeeMonthlyCents: 61_245, taxesAnnualCents: 298_000, taxesYear: 2025 },
  { source: "manual", addressLine: "17 Cedar Court", municipality: "Markham", lat: 43.8561, lon: -79.3370, priceCents: 129_900_000, propertyType: "Detached", beds: 4, baths: 3, garage: true, parkingSpaces: 4, taxesAnnualCents: 712_000, taxesYear: 2025 },
];

export async function seed(databaseUrl: string, log: (s: string) => void = console.log) {
  const db = createPool(databaseUrl);
  await migrate(db);
  const mailer = new MemoryMailer();
  const consent = buildConsent(process.env.OPERATOR_LEGAL_NAME);
  const app = buildApp({ db, mailer, blobs: new LocalBlobStore(path.join(os.tmpdir(), "seed-blobs")), jwtSecret: "seed-only-secret-not-used-elsewhere!!", appUrl: "http://localhost", consent });
  await app.ready();
  const k = () => uuidv7().replace(/-/g, "");
  const call = async (token: string | null, method: "GET" | "POST", url: string, payload?: unknown) => {
    const r = await app.inject({ method, url, payload: payload as never, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(method === "POST" ? { "idempotency-key": k() } : {}) } });
    if (r.statusCode >= 400) throw new Error(`${method} ${url} → ${r.statusCode} ${r.body}`);
    return r.json();
  };
  const login = async (email: string) => {
    await call(null, "POST", "/v1/auth/code", { email });
    const code = mailer.lastTo(email)!.text.match(/(\d{6})/)![1];
    return (await call(null, "POST", "/v1/auth/verify", { email, code })).accessToken as string;
  };

  try {
    const rt = await login(SEED.realtor);
    await call(rt, "POST", "/v1/realtors/me", { brokerageName: "Test Realty Inc. (seed)" });
    const existing = (await call(rt, "GET", "/v1/stories")).stories.find((s: { title: string }) => s.title === SEED.story);
    const storyId: string = existing?.id ?? (await call(rt, "POST", "/v1/stories", { title: SEED.story, maxPriceCents: 120_000_000 })).id;

    for (const b of SEED.buyers) {
      const bt = await login(b.email);
      const role = await app.inject({ method: "GET", url: `/v1/stories/${storyId}`, headers: { authorization: `Bearer ${bt}` } });
      if (role.statusCode === 200) continue;
      await call(rt, "POST", `/v1/stories/${storyId}/invitations`, { email: b.email });
      const token = mailer.lastTo(b.email)?.text.match(/invite\/(\S+)/)?.[1];
      if (!token) throw new Error(`no invitation email for ${b.email}`);
      await call(bt, "POST", `/v1/invitations/${token}/accept`, { consentVersion: consent.version, consentSha256: consent.sha256, displayName: b.name });
    }

    const ids: string[] = [];
    for (const l of LISTINGS) ids.push((await call(rt, "POST", `/v1/stories/${storyId}/listings`, l)).id);

    // Next Saturday, 10:00 to 13:00 Toronto time, 30-minute showings an hour apart.
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + ((6 - d.getUTCDay() + 7) % 7 || 7));
    const day = d.toISOString().slice(0, 10);
    const day0 = await call(rt, "GET", `/v1/stories/${storyId}/day?date=${day}`);
    if (!day0.stops.length)
      for (const [i, id] of ids.entries()) {
        const h = String(10 + i).padStart(2, "0");
        await call(rt, "POST", `/v1/stories/${storyId}/showings`, { listingId: id, startsAt: `${day}T${h}:00:00-05:00`, endsAt: `${day}T${h}:30:00-05:00` });
      }

    log(`Seeded story "${SEED.story}" (${storyId}) with ${ids.length} listings and showings on ${day}.`);
    log(`Sign in with ${SEED.realtor}, ${SEED.buyers.map((b) => b.email).join(", ")}; codes are printed by the dev server.`);
    if (consent.operator.startsWith("[")) log("Consent names a placeholder operator. Set OPERATOR_LEGAL_NAME before any real buyer joins.");
    return storyId;
  } finally {
    await app.close();
    await db.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to seed test users in production");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  await seed(url);
}
