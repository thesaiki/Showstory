import { buildApp } from "./app.js";
import { createPool } from "./db.js";
import { migrate } from "./migrate.js";
import { ConsoleMailer, LocalBlobStore, OPERATOR_PLACEHOLDER, buildConsent } from "./services.js";

const env = (k: string, fallback?: string) => {
  const v = process.env[k] ?? fallback;
  if (v === undefined) throw new Error(`${k} is required`);
  return v;
};

const db = createPool(env("DATABASE_URL"));
const secret = env("JWT_SECRET");
if (secret.length < 32) throw new Error("JWT_SECRET must be at least 32 characters");
const operator = process.env.OPERATOR_LEGAL_NAME ?? OPERATOR_PLACEHOLDER;
if (process.env.NODE_ENV === "production" && operator === OPERATOR_PLACEHOLDER)
  throw new Error("OPERATOR_LEGAL_NAME must be set in production: buyers' consent has to name who holds their data");
const testLoginCode = process.env.TEST_LOGIN_CODE;
if (testLoginCode !== undefined) {
  if (process.env.NODE_ENV === "production") throw new Error("TEST_LOGIN_CODE must never be set in production");
  if (!/^\d{6}$/.test(testLoginCode)) throw new Error("TEST_LOGIN_CODE must be 6 digits");
}
await migrate(db);
const app = buildApp({
  db,
  mailer: new ConsoleMailer(),
  blobs: new LocalBlobStore(env("BLOB_DIR", "./.data/blobs")),
  jwtSecret: secret,
  appUrl: env("APP_URL", "http://localhost:8081"),
  consent: buildConsent(operator),
  webDir: process.env.WEB_DIR,
  testLoginCode,
  corsOrigins: (process.env.CORS_ORIGINS ?? "http://localhost:8081").split(",").map((o) => o.trim()).filter(Boolean),
});
await app.listen({ host: "0.0.0.0", port: Number(env("PORT", "3000")) });
