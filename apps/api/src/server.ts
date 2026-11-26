import { buildApp } from "./app.js";
import { createPool } from "./db.js";
import { migrate } from "./migrate.js";
import { ConsoleMailer, LocalBlobStore } from "./services.js";

const env = (k: string, fallback?: string) => {
  const v = process.env[k] ?? fallback;
  if (v === undefined) throw new Error(`${k} is required`);
  return v;
};

const db = createPool(env("DATABASE_URL"));
const secret = env("JWT_SECRET");
if (secret.length < 32) throw new Error("JWT_SECRET must be at least 32 characters");
await migrate(db);
const app = buildApp({
  db,
  mailer: new ConsoleMailer(),
  blobs: new LocalBlobStore(env("BLOB_DIR", "./.data/blobs")),
  jwtSecret: secret,
  appUrl: env("APP_URL", "http://localhost:8081"),
});
await app.listen({ host: "0.0.0.0", port: Number(env("PORT", "3000")) });
