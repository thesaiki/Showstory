import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, harness, key, login, type Harness } from "./helpers.js";

let h: Harness;
let realtor: ReturnType<typeof as>;

beforeAll(async () => {
  h = await harness();
  const r = await login(h, "agent@brokerage.test");
  realtor = as(h, r.token);
  expect((await realtor.post("/v1/realtors/me", { brokerageName: "Test Realty" })).statusCode).toBe(200);
});
afterAll(() => h.close());

describe("Idempotency-Key on mutating REST calls", () => {
  it("requires the header", async () => {
    const r = await realtor.post("/v1/stories", { title: "No key" }, null);
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/Idempotency-Key/);
  });

  it("replays the stored response for a repeat with the same key and body", async () => {
    const k = key();
    const a = await realtor.post("/v1/stories", { title: "The Lees" }, k);
    const b = await realtor.post("/v1/stories", { title: "The Lees" }, k);
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    expect(b.headers["idempotent-replayed"]).toBe("true");
    expect(b.json().id).toBe(a.json().id);
    const count = await h.db.query("SELECT count(*)::int AS n FROM story WHERE title = 'The Lees'");
    expect(count.rows[0].n).toBe(1);
  });

  it("rejects the same key with a different body (422)", async () => {
    const k = key();
    await realtor.post("/v1/stories", { title: "First" }, k);
    const r = await realtor.post("/v1/stories", { title: "Second" }, k);
    expect(r.statusCode).toBe(422);
  });

  it("creates exactly one story when the same request races itself", async () => {
    const k = key();
    const results = await Promise.all(Array.from({ length: 5 }, () => realtor.post("/v1/stories", { title: "Race" }, k)));
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes.every((c) => c === 201 || c === 409)).toBe(true);
    const n = await h.db.query("SELECT count(*)::int AS n FROM story WHERE title = 'Race'");
    expect(n.rows[0].n).toBe(1);
    const conflictResp = results.find((r) => r.statusCode === 409);
    if (conflictResp) expect(conflictResp.headers["retry-after"]).toBe("1");
  });

  it("forgets failed requests so the client can retry with the same key", async () => {
    const k = key();
    const bad = await realtor.post("/v1/stories/00000000-0000-7000-8000-000000000000/invitations", { email: "x@y.test" }, k);
    expect(bad.statusCode).toBe(404);
    const rec = await h.db.query("SELECT count(*)::int AS n FROM idempotency_record WHERE key = $1", [k]);
    expect(rec.rows[0].n).toBe(0);
  });

  it("scopes keys per user, so two users can't collide", async () => {
    const other = await login(h, "agent2@brokerage.test");
    const o = as(h, other.token);
    await o.post("/v1/realtors/me", { brokerageName: "Other Realty" });
    const k = key();
    const a = await realtor.post("/v1/stories", { title: "Shared key" }, k);
    const b = await o.post("/v1/stories", { title: "Shared key" }, k);
    expect(b.headers["idempotent-replayed"]).toBeUndefined();
    expect(b.json().id).not.toBe(a.json().id);
  });
});
