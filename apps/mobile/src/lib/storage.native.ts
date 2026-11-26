/**
 * Phone storage: SQLite for the offline outbox and cached story data, SecureStore
 * (Keychain / Keystore) for the refresh token. Same exports as storage.ts (web).
 */
import * as SQLite from "expo-sqlite";
import * as SecureStore from "expo-secure-store";
import type { Mutation, OutboxStore } from "@showstory/domain";

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

function db(): Promise<SQLite.SQLiteDatabase> {
  dbPromise ??= (async () => {
    const d = await SQLite.openDatabaseAsync("showingstory.db");
    await d.execAsync(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        mutation_id TEXT NOT NULL UNIQUE,
        body TEXT NOT NULL
      );
    `);
    return d;
  })();
  return dbPromise;
}

export const kv = {
  async get<T>(key: string): Promise<T | null> {
    const row = await (await db()).getFirstAsync<{ value: string }>("SELECT value FROM kv WHERE key = ?", key);
    return row ? (JSON.parse(row.value) as T) : null;
  },
  async set(key: string, value: unknown): Promise<void> {
    await (await db()).runAsync("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, JSON.stringify(value));
  },
  async remove(key: string): Promise<void> {
    await (await db()).runAsync("DELETE FROM kv WHERE key = ?", key);
  },
};

export const secrets = {
  get: (k: string) => SecureStore.getItemAsync(k),
  set: (k: string, v: string) => SecureStore.setItemAsync(k, v),
  remove: (k: string) => SecureStore.deleteItemAsync(k),
};

/** Outbox rows are written before the UI updates, so a crash never loses a tap. */
export class SqliteOutboxStore implements OutboxStore {
  async append(m: Mutation) {
    await (await db()).runAsync("INSERT OR IGNORE INTO outbox (mutation_id, body) VALUES (?, ?)", m.mutationId, JSON.stringify(m));
  }
  async peek(limit: number) {
    const rows = await (await db()).getAllAsync<{ body: string }>("SELECT body FROM outbox ORDER BY seq LIMIT ?", limit);
    return rows.map((r) => JSON.parse(r.body) as Mutation);
  }
  async remove(ids: string[]) {
    if (!ids.length) return;
    const d = await db();
    await d.withTransactionAsync(async () => {
      for (const id of ids) await d.runAsync("DELETE FROM outbox WHERE mutation_id = ?", id);
    });
  }
  async size() {
    const r = await (await db()).getFirstAsync<{ n: number }>("SELECT count(*) AS n FROM outbox");
    return r?.n ?? 0;
  }
}

export const outboxStore: OutboxStore = new SqliteOutboxStore();
