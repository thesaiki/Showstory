/**
 * Web storage. The realtor web app works online, so localStorage is enough here; the
 * phone build uses SQLite instead (storage.native.ts), which survives app restarts in
 * basements with no signal.
 *
 * Every access is wrapped: private windows and blocked storage make localStorage throw,
 * and the app must still run (it just won't remember anything between visits).
 */
import type { Mutation, OutboxStore } from "@showstory/domain";

const mem = new Map<string, string>();

function read(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? mem.get(key) ?? null;
  } catch {
    return mem.get(key) ?? null;
  }
}
function write(key: string, value: string | null) {
  try {
    if (value === null) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, value);
  } catch {
    /* fall through to memory */
  }
  if (value === null) mem.delete(key);
  else mem.set(key, value);
}

export const kv = {
  async get<T>(key: string): Promise<T | null> {
    const v = read(`ss:${key}`);
    return v ? (JSON.parse(v) as T) : null;
  },
  async set(key: string, value: unknown): Promise<void> {
    write(`ss:${key}`, JSON.stringify(value));
  },
  async remove(key: string): Promise<void> {
    write(`ss:${key}`, null);
  },
};

/** Secrets (refresh token). On web there is no keychain; the token is short-lived and rotated. */
export const secrets = {
  get: (k: string) => Promise.resolve(read(`ss-secret:${k}`)),
  set: (k: string, v: string) => Promise.resolve(write(`ss-secret:${k}`, v)),
  remove: (k: string) => Promise.resolve(write(`ss-secret:${k}`, null)),
};

export class LocalOutboxStore implements OutboxStore {
  private load(): Mutation[] {
    return JSON.parse(read("ss:outbox") ?? "[]");
  }
  private save(items: Mutation[]) {
    write("ss:outbox", JSON.stringify(items));
  }
  async append(m: Mutation) {
    this.save([...this.load(), m]);
  }
  async peek(limit: number) {
    return this.load().slice(0, limit);
  }
  async remove(ids: string[]) {
    const s = new Set(ids);
    this.save(this.load().filter((m) => !s.has(m.mutationId)));
  }
  async size() {
    return this.load().length;
  }
}

export const outboxStore: OutboxStore = new LocalOutboxStore();
