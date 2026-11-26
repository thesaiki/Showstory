import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { uuidv7 } from "@showstory/domain";
import { buildApp } from "../src/app.js";
import { createPool, type Db } from "../src/db.js";
import { migrate } from "../src/migrate.js";
import { LocalBlobStore, MemoryMailer } from "../src/services.js";

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";

export interface Harness {
  app: FastifyInstance;
  db: Db;
  mailer: MemoryMailer;
  close(): Promise<void>;
}

/** A brand-new database per test file, migrated from scratch. */
export async function harness(): Promise<Harness> {
  const name = `showstory_t_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  const db = createPool(url.toString());
  await migrate(db);
  const mailer = new MemoryMailer();
  const blobs = new LocalBlobStore(await mkdtemp(path.join(os.tmpdir(), "ss-blobs-")));
  const app = buildApp({ db, mailer, blobs, jwtSecret: "test-secret-test-secret-test-secret!!", appUrl: "https://app.test" });
  await app.ready();
  return {
    app,
    db,
    mailer,
    async close() {
      await app.close();
      await db.end();
      const a = new pg.Client({ connectionString: ADMIN_URL });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.end();
    },
  };
}

export const key = () => uuidv7().replace(/-/g, "");

export async function login(h: Harness, email: string): Promise<{ token: string; userId: string }> {
  await h.app.inject({ method: "POST", url: "/v1/auth/code", payload: { email } });
  const code = h.mailer.lastTo(email)!.text.match(/(\d{6})/)![1];
  const r = await h.app.inject({ method: "POST", url: "/v1/auth/verify", payload: { email, code } });
  if (r.statusCode !== 200) throw new Error(`login failed ${r.body}`);
  return { token: r.json().accessToken, userId: r.json().userId };
}

/** Authenticated request helper; mutating calls get a fresh Idempotency-Key unless one is given. */
export function as(h: Harness, token: string) {
  const call = (method: "GET" | "POST" | "PATCH" | "PUT", url: string, payload?: unknown, idemKey?: string | null) =>
    h.app.inject({
      method,
      url,
      payload: payload as never,
      headers: {
        authorization: `Bearer ${token}`,
        ...(method !== "GET" && idemKey !== null ? { "idempotency-key": idemKey ?? key() } : {}),
      },
    });
  return {
    get: (url: string) => call("GET", url),
    post: (url: string, payload?: unknown, k?: string | null) => call("POST", url, payload, k),
    patch: (url: string, payload?: unknown, k?: string | null) => call("PATCH", url, payload, k),
    put: (url: string, payload?: unknown, k?: string | null) => call("PUT", url, payload, k),
  };
}

export async function consentBody() {
  return { consentVersion: "2026-11-26.1" };
}
