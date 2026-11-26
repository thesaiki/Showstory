import { useMemo, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { uuidv7, type Rating } from "@showstory/domain";
import { Banner, Button, Card, Chip, Field, H1, H2, P, Row, Screen, SyncStatus } from "../../components/ui";
import { useStory, type Capture, type CaptureItem, type StorySnapshot } from "../../lib/story-data";

const RATINGS: Rating[] = ["bad", "good", "better", "best"];
const LABEL: Record<Rating, string> = { bad: "Bad", good: "Good", better: "Better", best: "Best" };

/**
 * One screen, one tap per item, saved on the device as you go, so a dropped signal or a
 * closed app loses nothing. Target: a whole house in under 60 seconds.
 */
export default function CaptureScreen() {
  const { showingId, storyId } = useLocalSearchParams<{ showingId: string; storyId: string }>();
  const router = useRouter();
  const { snap, online, pending, error, clearError, write } = useStory(storyId);
  const [openComment, setOpenComment] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});

  const showing = snap.showings[showingId];
  const listing = showing ? snap.listings[showing.listingId] : undefined;
  const capture = useMemo(() => Object.values(snap.myCaptures).find((c) => c.showingId === showingId), [snap.myCaptures, showingId]);
  const criteria = Object.values(snap.criteria).filter((c) => !c.deletedAt).sort((a, b) => a.sortOrder - b.sortOrder);
  const musts = criteria.filter((c) => c.kind === "must");
  const nices = criteria.filter((c) => c.kind === "nice").sort((a, b) => (snap.myWeights[b.id] ?? 0) - (snap.myWeights[a.id] ?? 0));

  /** Creates the capture on first touch; every later write reuses its id. */
  const ensureCapture = (s: StorySnapshot, newId: string = uuidv7()): { id: string; s: StorySnapshot; created: boolean } => {
    const existing = Object.values(s.myCaptures).find((c) => c.showingId === showingId);
    if (existing) return { id: existing.id, s, created: false };
    const c: Capture = { id: newId, showingId, overallRating: null, summaryComment: null, startedAt: new Date().toISOString(), completedAt: null };
    return { id: c.id, s: { ...s, myCaptures: { ...s.myCaptures, [c.id]: c } }, created: true };
  };

  const startChange = (captureId: string) => ({ entity: "capture" as const, op: "upsert" as const, entityId: captureId, baseVersion: null, payload: { showingId, startedAt: new Date().toISOString() } });

  const setItem = (criterionId: string, patch: Partial<Pick<CaptureItem, "met" | "rating" | "comment">>) => {
    const { id: cid, created } = ensureCapture(snap);
    const changes = [
      ...(created ? [startChange(cid)] : []),
      { entity: "capture_item" as const, op: "upsert" as const, entityId: `${cid}:${criterionId}`, baseVersion: null, payload: { captureId: cid, criterionId, ...patch } },
    ];
    return write(changes, (s0) => {
      const { s } = ensureCapture(s0, cid);
      const key = `${cid}:${criterionId}`;
      const prev = s.myCaptureItems[key] ?? { captureId: cid, criterionId, met: null, rating: null, comment: null };
      return { ...s, myCaptureItems: { ...s.myCaptureItems, [key]: { ...prev, ...patch } } };
    });
  };

  const setOverall = (patch: Partial<Pick<Capture, "overallRating" | "summaryComment" | "completedAt">>) => {
    const { id: cid, created } = ensureCapture(snap);
    const changes = [
      ...(created ? [startChange(cid)] : []),
      { entity: "capture" as const, op: "upsert" as const, entityId: cid, baseVersion: null, payload: { showingId, ...patch } },
    ];
    return write(changes, (s0) => {
      const { s } = ensureCapture(s0, cid);
      return { ...s, myCaptures: { ...s.myCaptures, [cid]: { ...s.myCaptures[cid]!, ...patch } } };
    });
  };

  const item = (criterionId: string) => (capture ? snap.myCaptureItems[`${capture.id}:${criterionId}`] : undefined);

  if (!showing) return <Screen><P muted>Loading showing…</P></Screen>;

  const commentBox = (key: string, current: string | null | undefined, save: (v: string) => void) =>
    openComment === key ? (
      <Row>
        <Field label="Note" value={draft[key] ?? current ?? ""} onChangeText={(v) => setDraft((d) => ({ ...d, [key]: v }))} style={{ minWidth: 220 }} autoFocus />
        <Button title="Save" compact onPress={() => { save(draft[key] ?? ""); setOpenComment(null); }} />
      </Row>
    ) : (
      <Chip label={current ? `Note: ${current}` : "+ note"} onPress={() => setOpenComment(key)} />
    );

  return (
    <Screen>
      <H1>{listing?.addressLine ?? "Showing"}</H1>
      <SyncStatus online={online} pending={pending} />
      {error && <Banner text={error} tone="danger" onDismiss={clearError} />}
      {!criteria.length && <Banner text="No must-haves or good-to-haves yet. Add them under Must-haves so you have something to rate." />}

      {musts.length > 0 && <H2>Must-haves</H2>}
      {musts.map((c) => {
        const it = item(c.id);
        return (
          <Card key={c.id}>
            <P style={{ fontWeight: "600" }}>{c.label}</P>
            <Row wrap>
              <Chip label="Yes" selected={it?.met === true} onPress={() => setItem(c.id, { met: true })} />
              <Chip label="No" selected={it?.met === false} onPress={() => setItem(c.id, { met: false })} />
              {commentBox(`m:${c.id}`, it?.comment, (v) => setItem(c.id, { comment: v || null }))}
            </Row>
          </Card>
        );
      })}

      {nices.length > 0 && <H2>Good-to-haves</H2>}
      {nices.map((c) => {
        const it = item(c.id);
        const w = snap.myWeights[c.id] ?? 0;
        return (
          <Card key={c.id}>
            <Row wrap>
              <P style={{ fontWeight: "600" }}>{c.label}</P>
              {w > 0 ? <Chip label={`matters ${w}/5`} /> : <Chip label="not weighted" tone="warn" />}
            </Row>
            <Row wrap>
              {RATINGS.map((r) => (
                <Chip key={r} label={LABEL[r]} selected={it?.rating === r} onPress={() => setItem(c.id, { rating: r })} />
              ))}
              {commentBox(`n:${c.id}`, it?.comment, (v) => setItem(c.id, { comment: v || null }))}
            </Row>
          </Card>
        );
      })}

      <H2>Overall</H2>
      <Card>
        <Row wrap>
          {RATINGS.map((r) => (
            <Chip key={r} label={LABEL[r]} selected={capture?.overallRating === r} onPress={() => setOverall({ overallRating: r })} />
          ))}
        </Row>
        <Field
          label="One-line summary"
          placeholder="e.g. Great yard, kitchen needs work"
          value={draft.summary ?? capture?.summaryComment ?? ""}
          onChangeText={(v) => setDraft((d) => ({ ...d, summary: v }))}
          onBlur={() => draft.summary !== undefined && setOverall({ summaryComment: draft.summary || null })}
        />
        <P muted>Photos by room and voice notes arrive in the next build.</P>
        <Button
          title={capture?.completedAt ? "Update and close" : "Done with this house"}
          onPress={async () => {
            await setOverall({ ...(draft.summary !== undefined ? { summaryComment: draft.summary || null } : {}), completedAt: new Date().toISOString() });
            router.back();
          }}
        />
      </Card>
    </Screen>
  );
}
