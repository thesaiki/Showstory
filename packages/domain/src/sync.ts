import { uuidv7 } from "./uuid.js";

/**
 * Offline sync contract shared by the app and the API.
 *
 * Each tap on the device becomes one Mutation with a mutation_id made AT THE MOMENT OF
 * THE TAP. That id is the idempotency key: the server records it in applied_mutation and
 * answers a replay with the original ack, so a write is applied exactly once no matter how
 * many times a flaky basement connection makes the phone resend it.
 */
export const SYNC_ENTITIES = [
  "capture",
  "capture_item",
  "media",
  "shortlist_vote",
  "criterion",
  "criterion_weight",
] as const;
export type SyncEntity = (typeof SYNC_ENTITIES)[number];

export interface Mutation {
  mutationId: string;
  entity: SyncEntity;
  op: "upsert" | "delete";
  /** Primary key of the row (client-made UUIDv7, or a composite key string). */
  entityId: string;
  /** Row version the device last saw; used only for shared rows (criterion). */
  baseVersion: number | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface MutationAck {
  mutationId: string;
  status: "applied" | "duplicate" | "conflict" | "rejected";
  /** Server row version after the write. */
  version?: number;
  /** For conflict: the server's current row, so the device can show what changed. */
  current?: Record<string, unknown>;
  error?: string;
}

export interface PushRequest {
  deviceId: string;
  mutations: Mutation[];
}
export interface PushResponse {
  acks: MutationAck[];
}

export interface OutboxStore {
  append(m: Mutation): Promise<void>;
  /** Oldest first. */
  peek(limit: number): Promise<Mutation[]>;
  remove(ids: string[]): Promise<void>;
  size(): Promise<number>;
}

export type PushTransport = (req: PushRequest) => Promise<PushResponse>;

/** In-memory store for tests and for the web build; the app uses SQLite. */
export class MemoryOutboxStore implements OutboxStore {
  private items: Mutation[] = [];
  async append(m: Mutation) {
    this.items.push(m);
  }
  async peek(limit: number) {
    return this.items.slice(0, limit);
  }
  async remove(ids: string[]) {
    const s = new Set(ids);
    this.items = this.items.filter((m) => !s.has(m.mutationId));
  }
  async size() {
    return this.items.length;
  }
}

export class Outbox {
  private flushing: Promise<FlushResult> | null = null;

  constructor(
    private store: OutboxStore,
    private deviceId: string,
    private now: () => number = Date.now,
  ) {}

  async enqueue(m: Omit<Mutation, "mutationId" | "createdAt">): Promise<Mutation> {
    const t = this.now();
    const full: Mutation = { ...m, mutationId: uuidv7(t), createdAt: new Date(t).toISOString() };
    await this.store.append(full);
    return full;
  }

  /** Sends queued mutations in batches. Safe to call repeatedly or concurrently. */
  flush(transport: PushTransport, batchSize = 50): Promise<FlushResult> {
    this.flushing ??= this.doFlush(transport, batchSize).finally(() => (this.flushing = null));
    return this.flushing;
  }

  private async doFlush(transport: PushTransport, batchSize: number): Promise<FlushResult> {
    const result: FlushResult = { sent: 0, acked: 0, conflicts: [], rejected: [], networkError: null };
    for (;;) {
      const batch = await this.store.peek(batchSize);
      if (!batch.length) return result;
      let res: PushResponse;
      try {
        res = await transport({ deviceId: this.deviceId, mutations: batch });
      } catch (e) {
        // Keep everything; the same mutation_ids go again next time and the server dedupes.
        result.networkError = e instanceof Error ? e.message : String(e);
        return result;
      }
      result.sent += batch.length;
      const done: string[] = [];
      for (const a of res.acks) {
        if (a.status === "applied" || a.status === "duplicate") done.push(a.mutationId);
        else if (a.status === "conflict") {
          done.push(a.mutationId);
          result.conflicts.push(a);
        } else {
          done.push(a.mutationId);
          result.rejected.push(a);
        }
      }
      result.acked += done.length;
      await this.store.remove(done);
      // If the server acked nothing from a non-empty batch, stop rather than spin.
      if (!done.length) return result;
    }
  }
}

export interface FlushResult {
  sent: number;
  acked: number;
  conflicts: MutationAck[];
  rejected: MutationAck[];
  networkError: string | null;
}
