import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createPool, withTx, type Db } from "./db.js";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations");

/** Applies each migration file once, in name order. Idempotent: re-running applies nothing new. */
export async function migrate(db: Db): Promise<string[]> {
  await db.query("CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  const files = (await readdir(DIR)).filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];
  for (const f of files) {
    const sql = (await readFile(path.join(DIR, f), "utf8")).replace(/CREATE TABLE schema_migration[^;]*;/, "");
    const ran = await withTx(db, async (tx) => {
      // Lock first, then check, so two pods starting together can't both apply a file.
      await tx.query("SELECT pg_advisory_xact_lock(4242)");
      const done = await tx.query("SELECT 1 FROM schema_migration WHERE name = $1", [f]);
      if (done.rowCount) return false;
      await tx.query(sql);
      await tx.query("INSERT INTO schema_migration (name) VALUES ($1)", [f]);
      return true;
    });
    if (ran) applied.push(f);
  }
  return applied;
}

// Run only as the `migrate` entry point (also inside a bundle, where import.meta.url is shared).
if (/^migrate\.(ts|m?js)$/.test(path.basename(process.argv[1] ?? ""))) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const db = createPool(url);
  migrate(db)
    .then((a) => console.log(a.length ? `applied: ${a.join(", ")}` : "up to date"))
    .finally(() => db.end());
}
