import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { MemoryOutboxStore, Outbox, uuidv7, type PushRequest, type PushResponse } from "@showstory/domain";
import { as, harness, key, login, type Harness } from "./helpers.js";

/**
 * End-to-end: realtor → story → invite a couple → consent → paste-import a listing →
 * book showings → each buyer captures OFFLINE through the outbox → flaky sync → ranking,
 * day recap, CSV export, cost, data export and erasure.
 */
let h: Harness;
let realtor: ReturnType<typeof as>;
let alex: { api: ReturnType<typeof as>; token: string; userId: string };
let sam: { api: ReturnType<typeof as>; token: string; userId: string };
let storyId: string;
let listingA: string;
let listingB: string;
let showingA: string;
let showingB: string;
const crit = { beds: uuidv7(), quiet: uuidv7(), garage: uuidv7(), kitchen: uuidv7() };

const PASTE_A = `
123 Maple Avenue, Toronto, ON M4E 1A1
MLS#: E12345678     List Price: $1,149,000
Type: Detached
Bedrooms: 3+1   Washrooms: 3
Taxes: $5,432.10 / 2025
Garage Type: Detached   Parking Spaces: 2
Client Remarks: Gorgeous home. https://cdn.example.com/photo.jpg
`;

function transportFor(token: string, opts: { dropFirstAck?: boolean } = {}) {
  let drop = opts.dropFirstAck ?? false;
  return async (req: PushRequest): Promise<PushResponse> => {
    const r = await h.app.inject({ method: "POST", url: "/v1/sync/push", payload: req as never, headers: { authorization: `Bearer ${token}` } });
    if (r.statusCode !== 200) throw new Error(`push ${r.statusCode} ${r.body}`);
    if (drop) {
      drop = false;
      throw new Error("connection reset"); // server applied it; phone never heard back
    }
    return r.json();
  };
}

beforeAll(async () => {
  h = await harness();
  const r = await login(h, "agent@brokerage.test");
  realtor = as(h, r.token);
  await realtor.post("/v1/realtors/me", { brokerageName: "Maple Realty", recoRegistrationNo: "1234567" });
  const a = await login(h, "alex@home.test");
  const s = await login(h, "sam@home.test");
  alex = { api: as(h, a.token), ...a };
  sam = { api: as(h, s.token), ...s };
});
afterAll(() => h.close());

describe("story set-up", () => {
  it("realtor creates a story", async () => {
    const r = await realtor.post("/v1/stories", { title: "Alex & Sam", maxPriceCents: 120_000_000 });
    expect(r.statusCode).toBe(201);
    storyId = r.json().id;
  });

  it("buyers can't create stories", async () => {
    expect((await alex.api.post("/v1/stories", { title: "Mine" })).statusCode).toBe(403);
  });

  it("inviting the same email twice returns the same invitation and doesn't spam", async () => {
    const one = await realtor.post(`/v1/stories/${storyId}/invitations`, { email: "alex@home.test" });
    const two = await realtor.post(`/v1/stories/${storyId}/invitations`, { email: "ALEX@home.test" });
    expect(two.json().id).toBe(one.json().id);
    expect(two.json().emailSent).toBe(false);
    await realtor.post(`/v1/stories/${storyId}/invitations`, { email: "sam@home.test" });
  });

  it("a buyer sees nothing until they accept the consent text", async () => {
    const consent = (await alex.api.get("/v1/consent")).json();
    const token = h.mailer.lastTo("alex@home.test")!.text.match(/invite\/(\S+)/)![1];
    // Not a member yet
    expect((await alex.api.get(`/v1/stories/${storyId}`)).statusCode).toBe(404);
    // Wrong consent version is refused and the current text is returned
    const stale = await alex.api.post(`/v1/invitations/${token}/accept`, { consentVersion: "old", consentSha256: "x" });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().consent.version).toBe(consent.version);
    const ok = await alex.api.post(`/v1/invitations/${token}/accept`, { consentVersion: consent.version, consentSha256: consent.sha256, displayName: "Alex" });
    expect(ok.statusCode).toBe(200);
    expect((await alex.api.get(`/v1/stories/${storyId}`)).json().role).toBe("buyer");

    const samToken = h.mailer.lastTo("sam@home.test")!.text.match(/invite\/(\S+)/)![1];
    // Someone else can't use Sam's invitation
    expect((await alex.api.post(`/v1/invitations/${samToken}/accept`, { consentVersion: consent.version, consentSha256: consent.sha256 })).statusCode).toBe(403);
    expect((await sam.api.post(`/v1/invitations/${samToken}/accept`, { consentVersion: consent.version, consentSha256: consent.sha256, displayName: "Sam" })).statusCode).toBe(200);
    const rec = await h.db.query("SELECT count(*)::int AS n FROM consent WHERE story_id = $1", [storyId]);
    expect(rec.rows[0].n).toBe(2);
  });
});

describe("listing import", () => {
  it("paste import previews facts only, without remarks or photo links", async () => {
    const r = await realtor.post(`/v1/stories/${storyId}/listings/import`, { text: PASTE_A }, null);
    expect(r.statusCode).toBe(200);
    const p = r.json().preview;
    expect(p).toMatchObject({ mlsNumber: "E12345678", addressLine: "123 Maple Avenue", priceCents: 114_900_000, beds: 3, baths: 3, garage: true });
    expect(JSON.stringify(r.json())).not.toMatch(/Gorgeous|cdn\.example/);
  });

  it("URL import parses the link without fetching it", async () => {
    const r = await realtor.post(`/v1/stories/${storyId}/listings/import`, { url: "https://www.realtor.ca/real-estate/27654321/88-birch-crescent-toronto" }, null);
    expect(r.json().preview).toMatchObject({ addressLine: "88 Birch Crescent Toronto", sourceRef: "27654321" });
  });

  it("buyers can't import or share listings", async () => {
    expect((await alex.api.post(`/v1/stories/${storyId}/listings/import`, { text: PASTE_A }, null)).statusCode).toBe(403);
  });

  it("sharing the same house twice returns the existing listing", async () => {
    const preview = (await realtor.post(`/v1/stories/${storyId}/listings/import`, { text: PASTE_A }, null)).json().preview;
    const body = { source: "paste", ...preview, municipality: "Toronto", lat: 43.68, lon: -79.3 };
    delete body.sourceUrl;
    const a = await realtor.post(`/v1/stories/${storyId}/listings`, body);
    expect(a.statusCode).toBe(201);
    listingA = a.json().id;
    const again = await realtor.post(`/v1/stories/${storyId}/listings`, { ...body, addressLine: "123 Maple Ave." });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ id: listingA, duplicate: true });

    const b = await realtor.post(`/v1/stories/${storyId}/listings`, {
      source: "manual", addressLine: "88 Birch Crescent", municipality: "Toronto", priceCents: 109_500_000,
      propertyType: "Semi-Detached", beds: 3, baths: 2, garage: false,
    });
    listingB = b.json().id;
    expect(b.statusCode).toBe(201);
  });

  it("estimates closing and monthly costs from the price only", async () => {
    const r = await alex.api.get(`/v1/listings/${listingA}/cost?closingDate=2027-02-01&firstTimeBuyer=true`);
    expect(r.statusCode).toBe(200);
    const c = r.json();
    expect(c.inToronto).toBe(true);
    // $1,149,000: provincial 275+1950+2250+14980 = 19,455; Toronto same; refunds 4,000 + 4,475
    expect(c.landTransferTax.provincial).toBe(1_945_500);
    expect(c.landTransferTax.municipal).toBe(1_945_500);
    expect(c.landTransferTax.total).toBe(1_945_500 * 2 - 847_500);
    expect(c.monthly.propertyTaxCents).toBe(Math.round(543_210 / 12));
  });
});

describe("showings and offline capture", () => {
  it("realtor books two showings", async () => {
    const a = await realtor.post(`/v1/stories/${storyId}/showings`, { listingId: listingA, startsAt: "2026-12-05T10:00:00-05:00", endsAt: "2026-12-05T10:30:00-05:00" });
    const b = await realtor.post(`/v1/stories/${storyId}/showings`, { listingId: listingB, startsAt: "2026-12-05T11:00:00-05:00", endsAt: "2026-12-05T11:30:00-05:00" });
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    showingA = a.json().id;
    showingB = b.json().id;
  });

  it("buyers set up criteria and weights through sync", async () => {
    const ob = new Outbox(new MemoryOutboxStore(), "alex-phone");
    const c = (id: string, kind: string, label: string, rule: unknown) =>
      ob.enqueue({ entity: "criterion", op: "upsert", entityId: id, baseVersion: null, payload: { storyId, kind, label, rule } });
    await c(crit.beds, "must", "3+ bedrooms", { field: "beds", op: ">=", value: 3 });
    await c(crit.quiet, "must", "Quiet street", null);
    await c(crit.garage, "nice", "Garage", { field: "garage", op: "truthy" });
    await c(crit.kitchen, "nice", "Updated kitchen", null);
    for (const [id, w] of [[crit.garage, 5], [crit.kitchen, 1]] as const)
      await ob.enqueue({ entity: "criterion_weight", op: "upsert", entityId: id, baseVersion: null, payload: { criterionId: id, weight: w } });
    const r = await ob.flush(transportFor(alex.token));
    expect(r).toMatchObject({ acked: 6, rejected: [], conflicts: [] });

    const sob = new Outbox(new MemoryOutboxStore(), "sam-phone");
    for (const [id, w] of [[crit.garage, 1], [crit.kitchen, 5]] as const)
      await sob.enqueue({ entity: "criterion_weight", op: "upsert", entityId: id, baseVersion: null, payload: { criterionId: id, weight: w } });
    expect((await sob.flush(transportFor(sam.token))).acked).toBe(2);
  });

  it("a capture made in a basement syncs once, even when the first ack is lost", async () => {
    const store = new MemoryOutboxStore();
    const ob = new Outbox(store, "alex-phone");
    const capA = uuidv7();
    // --- offline: nothing is sent yet ---
    await ob.enqueue({ entity: "capture", op: "upsert", entityId: capA, baseVersion: null, payload: { showingId: showingA, startedAt: "2026-12-05T10:02:00-05:00" } });
    await ob.enqueue({ entity: "capture_item", op: "upsert", entityId: `${capA}:${crit.quiet}`, baseVersion: null, payload: { captureId: capA, criterionId: crit.quiet, met: true } });
    await ob.enqueue({ entity: "capture_item", op: "upsert", entityId: `${capA}:${crit.kitchen}`, baseVersion: null, payload: { captureId: capA, criterionId: crit.kitchen, rating: "bad", comment: "Dated cabinets" } });
    const photo = Buffer.from("fake-jpeg-bytes");
    const mediaId = uuidv7();
    await ob.enqueue({ entity: "media", op: "upsert", entityId: mediaId, baseVersion: null, payload: { captureId: capA, kind: "photo", roomTag: "kitchen", sha256: createHash("sha256").update(photo).digest("hex"), bytes: photo.length } });
    await ob.enqueue({ entity: "capture", op: "upsert", entityId: capA, baseVersion: null, payload: { showingId: showingA, overallRating: "good", summaryComment: "Nice yard", completedAt: "2026-12-05T10:25:00-05:00" } });
    expect(await store.size()).toBe(5);

    // --- back in signal: first push is applied but the response is lost ---
    const t = transportFor(alex.token, { dropFirstAck: true });
    const first = await ob.flush(t);
    expect(first.networkError).toBe("connection reset");
    expect(await store.size()).toBe(5);
    const second = await ob.flush(t);
    expect(second.acked).toBe(5);
    expect(await store.size()).toBe(0);

    const items = await h.db.query("SELECT count(*)::int AS n FROM capture_item WHERE capture_id = $1", [capA]);
    expect(items.rows[0].n).toBe(2);
    const cap = await h.db.query("SELECT overall_rating, summary_comment, started_at IS NOT NULL AS started FROM capture WHERE id = $1", [capA]);
    expect(cap.rows[0]).toEqual({ overall_rating: "good", summary_comment: "Nice yard", started: true });

    // Photo upload is idempotent too
    const up = () => h.app.inject({ method: "PUT", url: `/v1/media/${mediaId}/content`, payload: photo, headers: { authorization: `Bearer ${alex.token}`, "content-type": "image/jpeg" } });
    expect((await up()).statusCode).toBe(201);
    expect((await up()).json().replayed).toBe(true);
    const wrong = await h.app.inject({ method: "PUT", url: `/v1/media/${mediaId}/content`, payload: Buffer.from("other"), headers: { authorization: `Bearer ${alex.token}`, "content-type": "image/jpeg" } });
    expect(wrong.statusCode).toBe(409);
  });

  it("Sam captures independently and can't touch Alex's capture", async () => {
    const ob = new Outbox(new MemoryOutboxStore(), "sam-phone");
    const capA = uuidv7();
    const capB = uuidv7();
    await ob.enqueue({ entity: "capture", op: "upsert", entityId: capA, baseVersion: null, payload: { showingId: showingA } });
    await ob.enqueue({ entity: "capture_item", op: "upsert", entityId: `${capA}:${crit.quiet}`, baseVersion: null, payload: { captureId: capA, criterionId: crit.quiet, met: true } });
    await ob.enqueue({ entity: "capture_item", op: "upsert", entityId: `${capA}:${crit.kitchen}`, baseVersion: null, payload: { captureId: capA, criterionId: crit.kitchen, rating: "best" } });
    await ob.enqueue({ entity: "capture", op: "upsert", entityId: capB, baseVersion: null, payload: { showingId: showingB } });
    await ob.enqueue({ entity: "capture_item", op: "upsert", entityId: `${capB}:${crit.quiet}`, baseVersion: null, payload: { captureId: capB, criterionId: crit.quiet, met: false } });
    const alexCap = (await h.db.query("SELECT id FROM capture WHERE user_id = $1", [alex.userId])).rows[0].id;
    await ob.enqueue({ entity: "capture_item", op: "upsert", entityId: `${alexCap}:${crit.kitchen}`, baseVersion: null, payload: { captureId: alexCap, criterionId: crit.kitchen, rating: "best" } });
    const r = await ob.flush(transportFor(sam.token));
    expect(r.acked).toBe(6);
    expect(r.rejected.map((x) => x.error)).toEqual(["Not allowed"]);
    // A second capture for the same showing from the same buyer is a conflict, not a duplicate row
    const ob2 = new Outbox(new MemoryOutboxStore(), "sam-tablet");
    await ob2.enqueue({ entity: "capture", op: "upsert", entityId: uuidv7(), baseVersion: null, payload: { showingId: showingA } });
    const r2 = await ob2.flush(transportFor(sam.token));
    expect(r2.conflicts[0]?.current).toEqual({ id: capA });
  });

  it("pull returns shared rows to everyone and private rows only to their owner", async () => {
    const a = (await alex.api.get(`/v1/sync/pull?storyId=${storyId}&cursor=0`)).json();
    expect(a.listings).toHaveLength(2);
    expect(a.criteria).toHaveLength(4);
    expect(a.myCaptures).toHaveLength(1);
    expect(a.myWeights.map((w: { weight: number }) => w.weight).sort()).toEqual([1, 5]);
    // incremental: nothing new since the cursor
    const again = (await alex.api.get(`/v1/sync/pull?storyId=${storyId}&cursor=${a.cursor}`)).json();
    expect(again.listings).toHaveLength(0);
    expect(again.cursor).toBe(a.cursor);
  });
});

describe("ranking, recap and export", () => {
  it("drops the home that failed a must-have and shows the partners' disagreement", async () => {
    const r = await alex.api.get(`/v1/stories/${storyId}/ranking`);
    const homes = r.json().homes;
    const a = homes.find((x: { listingId: string }) => x.listingId === listingA);
    const b = homes.find((x: { listingId: string }) => x.listingId === listingB);
    expect(b.status).toBe("failed");
    expect(b.failReasons[0].label).toBe("Quiet street");
    expect(a.status).toBe("ranked");
    expect(a.rank).toBe(1);
    // Alex: garage auto-best 5*3 + kitchen bad 1*0 = 15/18 ; Sam: garage 1*3 + kitchen best 5*3 = 18/18
    expect(a.scores[alex.userId]).toBeCloseTo(0.833, 3);
    expect(a.scores[sam.userId]).toBe(1);
    expect(a.disagreements.find((d: { kind: string }) => d.kind === "item").label).toBe("Updated kitchen");
  });

  it("leaves homes nobody has seen yet out of the ranking", async () => {
    const c = await realtor.post(`/v1/stories/${storyId}/listings`, { source: "manual", addressLine: "9 Future Lane", municipality: "Toronto", priceCents: 90_000_000, beds: 3 });
    await realtor.post(`/v1/stories/${storyId}/showings`, { listingId: c.json().id, startsAt: "2030-01-05T10:00:00-05:00", endsAt: "2030-01-05T10:30:00-05:00" });
    const homes = (await alex.api.get(`/v1/stories/${storyId}/ranking`)).json().homes;
    expect(homes.find((h: { listingId: string }) => h.listingId === c.json().id)).toBeUndefined();
  });

  it("day recap orders the showings and includes both buyers", async () => {
    const r = (await realtor.get(`/v1/stories/${storyId}/day?date=2026-12-05`)).json();
    expect(r.stops.map((s: { id: string }) => s.id)).toEqual([showingA, showingB]);
    expect(r.stops[0].buyers).toHaveLength(2);
  });

  it("exports every capture to CSV with Excel-safe cells", async () => {
    const r = await realtor.get(`/v1/stories/${storyId}/export.csv`);
    expect(r.headers["content-type"]).toMatch(/text\/csv/);
    const lines = r.body.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toMatch(/^showing_start,address/);
    expect(lines.some((l) => l.includes("Dated cabinets"))).toBe(true);
  });

  it("withdrawing a listing reaches buyers on next pull", async () => {
    const before = (await sam.api.get(`/v1/sync/pull?storyId=${storyId}&cursor=0`)).json().cursor;
    await realtor.post(`/v1/listings/${listingB}/withdraw`);
    const after = (await sam.api.get(`/v1/sync/pull?storyId=${storyId}&cursor=${before}`)).json();
    expect(after.listings).toEqual([expect.objectContaining({ id: listingB, status: "withdrawn" })]);
  });
});

describe("privacy", () => {
  it("exports a buyer's own data", async () => {
    const r = (await sam.api.get("/v1/me/data-export")).json();
    expect(r.user.email).toBe("sam@home.test");
    expect(r.consents).toHaveLength(1);
    expect(r.captures.length).toBeGreaterThan(0);
  });

  it("erases a buyer once, and a repeat returns the same result", async () => {
    const first = await sam.api.post("/v1/me/erase", undefined, null);
    expect(first.statusCode).toBe(202);
    expect(first.json().report.captures).toBe(2);
    const again = await sam.api.post("/v1/me/erase", undefined, null);
    expect(again.statusCode).toBe(200);
    expect(again.json().replayed).toBe(true);
    const left = await h.db.query("SELECT count(*)::int AS n FROM capture WHERE user_id = $1", [sam.userId]);
    expect(left.rows[0].n).toBe(0);
    const u = await h.db.query("SELECT email, erased_at IS NOT NULL AS erased FROM app_user WHERE id = $1", [sam.userId]);
    expect(u.rows[0]).toEqual({ email: null, erased: true });
    // Sam no longer has access
    expect((await sam.api.get(`/v1/stories/${storyId}`)).statusCode).toBe(404);
  });
});

describe("auth", () => {
  it("locks a code after 5 wrong attempts", async () => {
    await h.app.inject({ method: "POST", url: "/v1/auth/code", payload: { email: "eve@x.test" } });
    const good = h.mailer.lastTo("eve@x.test")!.text.match(/(\d{6})/)![1];
    const wrong = good === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await h.app.inject({ method: "POST", url: "/v1/auth/verify", payload: { email: "eve@x.test", code: wrong } });
    const r = await h.app.inject({ method: "POST", url: "/v1/auth/verify", payload: { email: "eve@x.test", code: good } });
    expect(r.statusCode).toBe(401);
  });

  it("rotates refresh tokens and revokes the family on reuse", async () => {
    await h.app.inject({ method: "POST", url: "/v1/auth/code", payload: { email: "rt@x.test" } });
    const code = h.mailer.lastTo("rt@x.test")!.text.match(/(\d{6})/)![1];
    const t0 = (await h.app.inject({ method: "POST", url: "/v1/auth/verify", payload: { email: "rt@x.test", code } })).json().refreshToken;
    const t1 = (await h.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: t0 } })).json().refreshToken;
    expect(t1).toBeTruthy();
    expect((await h.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: t0 } })).statusCode).toBe(401);
    // t1 was revoked by the reuse of t0
    expect((await h.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: t1 } })).statusCode).toBe(401);
  });

  it("gives no fixed code unless the test-login setting is on", async () => {
    await h.app.inject({ method: "POST", url: "/v1/auth/code", payload: { email: "pat@showingstory.test" } });
    expect(h.mailer.lastTo("pat@showingstory.test")!.text).not.toMatch(/246810/);
  });

  it("rejects unsigned requests", async () => {
    const r = await h.app.inject({ method: "GET", url: "/v1/stories", headers: { authorization: "Bearer nope" } });
    expect(r.statusCode).toBe(401);
    expect(key()).toHaveLength(32);
  });
});
