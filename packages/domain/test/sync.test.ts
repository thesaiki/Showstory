import { describe, expect, it } from "vitest";
import { MemoryOutboxStore, Outbox, type PushRequest, type PushResponse } from "../src/sync.js";
import { UUID_RE, uuidv7 } from "../src/uuid.js";

describe("uuidv7", () => {
  it("is a valid v7 UUID", () => {
    const id = uuidv7();
    expect(id).toMatch(UUID_RE);
    expect(id[14]).toBe("7");
  });
  it("sorts by creation time", () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_001);
    expect(a < b).toBe(true);
  });
});

/** Fake server that dedupes by mutation id, like the real one. */
function fakeServer() {
  const seen = new Set<string>();
  const applied: string[] = [];
  let failNext = 0;
  const transport = async (req: PushRequest): Promise<PushResponse> => {
    if (failNext > 0) {
      failNext--;
      throw new Error("network down");
    }
    return {
      acks: req.mutations.map((m) => {
        if (seen.has(m.mutationId)) return { mutationId: m.mutationId, status: "duplicate" as const };
        seen.add(m.mutationId);
        applied.push(m.entityId);
        return { mutationId: m.mutationId, status: "applied" as const, version: 1 };
      }),
    };
  };
  return { transport, applied, failNext: (n: number) => (failNext = n) };
}

const rating = (id: string) => ({
  entity: "capture_item" as const,
  op: "upsert" as const,
  entityId: id,
  baseVersion: null,
  payload: { rating: "best" },
});

describe("Outbox", () => {
  it("keeps mutations through a network failure and sends them once on reconnect", async () => {
    const store = new MemoryOutboxStore();
    const ob = new Outbox(store, "dev1");
    const srv = fakeServer();
    await ob.enqueue(rating("i1"));
    await ob.enqueue(rating("i2"));

    srv.failNext(1);
    const r1 = await ob.flush(srv.transport);
    expect(r1.networkError).toBe("network down");
    expect(await store.size()).toBe(2);

    const r2 = await ob.flush(srv.transport);
    expect(r2.acked).toBe(2);
    expect(await store.size()).toBe(0);
    expect(srv.applied).toEqual(["i1", "i2"]);
  });

  it("applies a write once when the ack is lost and the batch is resent", async () => {
    const store = new MemoryOutboxStore();
    const ob = new Outbox(store, "dev1");
    const srv = fakeServer();
    await ob.enqueue(rating("i1"));

    // Server applies it but the response never reaches the phone.
    let drop = true;
    const lossy = async (req: PushRequest) => {
      const res = await srv.transport(req);
      if (drop) {
        drop = false;
        throw new Error("timeout");
      }
      return res;
    };
    await ob.flush(lossy);
    expect(await store.size()).toBe(1);
    const r = await ob.flush(lossy);
    expect(r.acked).toBe(1);
    expect(srv.applied).toEqual(["i1"]);
  });

  it("does not run two flushes at once", async () => {
    const store = new MemoryOutboxStore();
    const ob = new Outbox(store, "dev1");
    let calls = 0;
    const slow = async (req: PushRequest): Promise<PushResponse> => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return { acks: req.mutations.map((m) => ({ mutationId: m.mutationId, status: "applied" as const })) };
    };
    await ob.enqueue(rating("i1"));
    const [a, b] = await Promise.all([ob.flush(slow), ob.flush(slow)]);
    expect(a).toBe(b);
    expect(calls).toBe(1);
  });

  it("batches large queues", async () => {
    const store = new MemoryOutboxStore();
    const ob = new Outbox(store, "dev1");
    const srv = fakeServer();
    for (let i = 0; i < 120; i++) await ob.enqueue(rating(`i${i}`));
    const r = await ob.flush(srv.transport, 50);
    expect(r.sent).toBe(120);
    expect(srv.applied.length).toBe(120);
  });
});
