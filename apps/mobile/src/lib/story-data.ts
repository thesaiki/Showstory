import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { Outbox, uuidv7, type FlushResult, type Mutation, type Rating, type Rule } from "@showstory/domain";
import { api } from "./api";
import { kv, outboxStore } from "./storage";

/**
 * A local copy of one story. Screens read only from this copy, so they work with no
 * signal. Writes go to the copy first and into the outbox; the outbox drains to the API
 * whenever there is a connection.
 */
export interface Listing {
  id: string;
  mlsNumber: string | null;
  addressLine: string;
  municipality: string | null;
  priceCents: number | null;
  propertyType: string | null;
  beds: number | null;
  bedsPlus: number | null;
  baths: number | null;
  taxesAnnualCents: number | null;
  condoFeeMonthlyCents: number | null;
  parkingSpaces: number | null;
  garage: boolean | null;
  sourceUrl: string | null;
  status: "shared" | "withdrawn";
}
export interface Criterion {
  id: string;
  kind: "must" | "nice";
  label: string;
  rule: Rule | null;
  sortOrder: number;
  deletedAt: string | null;
}
export interface Showing {
  id: string;
  listingId: string;
  startsAt: string;
  endsAt: string;
  status: "booked" | "done" | "cancelled";
}
export interface Capture {
  id: string;
  showingId: string;
  overallRating: Rating | null;
  summaryComment: string | null;
  startedAt: string | null;
  completedAt: string | null;
}
export interface CaptureItem {
  captureId: string;
  criterionId: string;
  met: boolean | null;
  rating: Rating | null;
  comment: string | null;
}

export interface StorySnapshot {
  storyId: string;
  cursor: number;
  role: "realtor" | "buyer" | null;
  story: { id: string; title: string; maxPriceCents: number | null } | null;
  listings: Record<string, Listing>;
  criteria: Record<string, Criterion>;
  showings: Record<string, Showing>;
  votes: Record<string, { listingId: string; userId: string; state: "want" | "maybe" | "pass" }>;
  myWeights: Record<string, number>;
  myCaptures: Record<string, Capture>;
  myCaptureItems: Record<string, CaptureItem>;
  pulledAt: string | null;
}

const empty = (storyId: string): StorySnapshot => ({
  storyId,
  cursor: 0,
  role: null,
  story: null,
  listings: {},
  criteria: {},
  showings: {},
  votes: {},
  myWeights: {},
  myCaptures: {},
  myCaptureItems: {},
  pulledAt: null,
});

type PullPage = {
  role: StorySnapshot["role"];
  cursor: number;
  hasMore: boolean;
  story: Array<StorySnapshot["story"] & object>;
  listings: Listing[];
  criteria: Criterion[];
  showings: Showing[];
  votes: Array<{ listingId: string; userId: string; state: "want" | "maybe" | "pass" }>;
  myWeights: Array<{ criterionId: string; weight: number }>;
  myCaptures: Capture[];
  myCaptureItems: CaptureItem[];
};

export function mergePull(s: StorySnapshot, p: PullPage): StorySnapshot {
  const n: StorySnapshot = { ...s, cursor: p.cursor, role: p.role, pulledAt: new Date().toISOString() };
  if (p.story[0]) n.story = { id: p.story[0].id, title: p.story[0].title, maxPriceCents: p.story[0].maxPriceCents };
  n.listings = { ...s.listings, ...Object.fromEntries(p.listings.map((x) => [x.id, x])) };
  n.criteria = { ...s.criteria, ...Object.fromEntries(p.criteria.map((x) => [x.id, x])) };
  n.showings = { ...s.showings, ...Object.fromEntries(p.showings.map((x) => [x.id, x])) };
  n.votes = { ...s.votes, ...Object.fromEntries(p.votes.map((x) => [`${x.listingId}:${x.userId}`, x])) };
  n.myWeights = { ...s.myWeights, ...Object.fromEntries(p.myWeights.map((x) => [x.criterionId, x.weight])) };
  n.myCaptures = { ...s.myCaptures, ...Object.fromEntries(p.myCaptures.map((x) => [x.id, x])) };
  n.myCaptureItems = { ...s.myCaptureItems, ...Object.fromEntries(p.myCaptureItems.map((x) => [`${x.captureId}:${x.criterionId}`, x])) };
  return n;
}

// ---- outbox (one per device) ----
let outboxP: Promise<Outbox> | null = null;
function outbox(): Promise<Outbox> {
  outboxP ??= (async () => {
    let deviceId = await kv.get<string>("deviceId");
    if (!deviceId) {
      deviceId = uuidv7();
      await kv.set("deviceId", deviceId);
    }
    return new Outbox(outboxStore, deviceId);
  })();
  return outboxP;
}

export async function flushOutbox(): Promise<FlushResult> {
  const ob = await outbox();
  return ob.flush((req) => api("POST", "/v1/sync/push", req, { idempotencyKey: null }));
}

export async function pendingCount(): Promise<number> {
  return outboxStore.size();
}

type Change = Omit<Mutation, "mutationId" | "createdAt">;

export function useStory(storyId: string) {
  const [snap, setSnap] = useState<StorySnapshot>(() => empty(storyId));
  const [online, setOnline] = useState<boolean | null>(null);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const snapRef = useRef(snap);
  snapRef.current = snap;

  const save = useCallback(
    async (next: StorySnapshot) => {
      snapRef.current = next;
      setSnap(next);
      await kv.set(`story:${storyId}`, next);
    },
    [storyId],
  );

  const sync = useCallback(async () => {
    try {
      const f = await flushOutbox();
      if (f.networkError) throw new Error(f.networkError);
      if (f.rejected.length) setError(`${f.rejected.length} change(s) were refused: ${f.rejected[0]?.error}`);
      let s = snapRef.current;
      for (let i = 0; i < 20; i++) {
        const p = await api<PullPage>("GET", `/v1/sync/pull?storyId=${storyId}&cursor=${s.cursor}`);
        s = mergePull(s, p);
        if (!p.hasMore) break;
      }
      await save(s);
      setOnline(true);
    } catch (e) {
      setOnline(false);
      if (e instanceof Error && !/fetch|network|Failed/i.test(e.message)) setError(e.message);
    } finally {
      setPending(await pendingCount());
    }
  }, [storyId, save]);

  // Show the cached copy straight away (works offline)…
  useEffect(() => {
    let live = true;
    kv.get<StorySnapshot>(`story:${storyId}`).then((cached) => {
      // …unless a fresh pull already landed while the cache was loading.
      if (cached && live && !snapRef.current.pulledAt) {
        snapRef.current = cached;
        setSnap(cached);
      }
    });
    return () => {
      live = false;
    };
  }, [storyId]);

  // …and sync every time the screen comes into focus (e.g. back from adding a listing).
  useFocusEffect(
    useCallback(() => {
      void sync();
    }, [sync]),
  );

  /** Apply a change locally at once, queue it, then try to send. */
  const write = useCallback(
    async (changes: Change[], patch: (s: StorySnapshot) => StorySnapshot) => {
      const ob = await outbox();
      for (const c of changes) await ob.enqueue(c);
      await save(patch(snapRef.current));
      setPending(await pendingCount());
      void sync();
    },
    [save, sync],
  );

  return { snap, online, pending, error, clearError: () => setError(null), sync, write };
}
