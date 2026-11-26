import { useMemo, useState } from "react";
import { Linking } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { rankListings, type Criterion as DomainCriterion } from "@showstory/domain";
import { Banner, Button, Card, Chip, Field, H1, H2, P, Row, Screen, SyncStatus } from "../../../components/ui";
import { api, money } from "../../../lib/api";
import { useAuth } from "../../../lib/auth";
import { useStory, type Listing, type StorySnapshot } from "../../../lib/story-data";

const fmtTime = (iso: string) => new Date(iso).toLocaleString("en-CA", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Over-price and failed must-have flags, computed on the device from cached data. */
function useFlags(snap: StorySnapshot) {
  return useMemo(() => {
    const criteria: DomainCriterion[] = Object.values(snap.criteria).filter((c) => !c.deletedAt).map((c) => ({ id: c.id, kind: c.kind, label: c.label, rule: c.rule }));
    const listings = Object.values(snap.listings).filter((l) => l.status === "shared");
    const r = rankListings({
      maxPrice: snap.story?.maxPriceCents ?? null,
      buyers: [],
      criteria,
      weights: {},
      listings: listings.map((l) => ({ id: l.id, price: l.priceCents, facts: { beds: l.beds, baths: l.baths, garage: l.garage, parkingSpaces: l.parkingSpaces, propertyType: l.propertyType } })),
      captures: {},
    });
    return new Map(r.map((x) => [x.listingId, x]));
  }, [snap]);
}

export default function StoryHome() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { userId } = useAuth();
  const { snap, online, pending, error, clearError, sync, write } = useStory(id);
  const flags = useFlags(snap);
  const [inviteEmail, setInviteEmail] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isRealtor = snap.role === "realtor";

  const listings = Object.values(snap.listings).sort((a, b) => (a.status === b.status ? a.addressLine.localeCompare(b.addressLine) : a.status === "shared" ? -1 : 1));
  const showings = Object.values(snap.showings).filter((s) => s.status !== "cancelled").sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  const invite = async () => {
    setBusy(true);
    try {
      const r = await api<{ emailSent: boolean }>("POST", `/v1/stories/${id}/invitations`, { email: inviteEmail.trim() });
      setNote(r.emailSent ? `Invitation sent to ${inviteEmail.trim()}.` : `${inviteEmail.trim()} was already invited recently.`);
      setInviteEmail("");
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Could not invite");
    } finally {
      setBusy(false);
    }
  };

  const vote = (l: Listing, state: "want" | "maybe" | "pass") =>
    write([{ entity: "shortlist_vote", op: "upsert", entityId: l.id, baseVersion: null, payload: { listingId: l.id, state } }], (s) => ({
      ...s,
      votes: { ...s.votes, [`${l.id}:${userId}`]: { listingId: l.id, userId: userId!, state } },
    }));

  return (
    <Screen>
      <H1>{snap.story?.title ?? "Story"}</H1>
      <P muted>Max price {money(snap.story?.maxPriceCents)}</P>
      <SyncStatus online={online} pending={pending} />
      {error && <Banner text={error} tone="danger" onDismiss={clearError} />}
      {note && <Banner text={note} tone="ok" onDismiss={() => setNote(null)} />}

      <Row wrap>
        {isRealtor && <Button title="Add listing" onPress={() => router.push(`/story/${id}/add-listing`)} />}
        <Button title="Must-haves" kind="secondary" onPress={() => router.push(`/story/${id}/criteria`)} />
        <Button title="Ranking" kind="secondary" onPress={() => router.push(`/story/${id}/ranking`)} />
        <Button title="Showing day" kind="secondary" onPress={() => router.push(`/story/${id}/day`)} />
        <Button title="Sync" kind="secondary" onPress={sync} />
      </Row>

      {isRealtor && (
        <Card>
          <H2>Invite a buyer</H2>
          <Row>
            <Field label="Buyer's email" value={inviteEmail} onChangeText={setInviteEmail} autoCapitalize="none" keyboardType="email-address" inputMode="email" style={{ minWidth: 240 }} />
          </Row>
          <Button title="Send invitation" kind="secondary" busy={busy} disabled={!/\S+@\S+\.\S+/.test(inviteEmail)} onPress={invite} />
        </Card>
      )}

      <H2>Showings</H2>
      {!showings.length && <P muted>No showings booked yet.</P>}
      {showings.map((s) => {
        const l = snap.listings[s.listingId];
        const mine = Object.values(snap.myCaptures).find((c) => c.showingId === s.id);
        return (
          <Card key={s.id}>
            <P style={{ fontWeight: "600" }}>{l?.addressLine ?? "Listing"}</P>
            <P muted>{fmtTime(s.startsAt)}</P>
            {!isRealtor && <Button title={mine?.completedAt ? "Edit my notes" : mine ? "Continue capture" : "Capture this showing"} onPress={() => router.push(`/capture/${s.id}?storyId=${id}`)} />}
          </Card>
        );
      })}

      <H2>Listings</H2>
      {!listings.length && <P muted>{isRealtor ? "Paste an MLS client report or a listing link to share the first home." : "Your realtor hasn't shared any homes yet."}</P>}
      {listings.map((l) => {
        const f = flags.get(l.id);
        const myVote = snap.votes[`${l.id}:${userId}`]?.state;
        const others = Object.values(snap.votes).filter((v) => v.listingId === l.id && v.userId !== userId);
        return (
          <Card key={l.id} style={l.status === "withdrawn" ? { opacity: 0.6 } : undefined}>
            <Row wrap>
              <P style={{ fontWeight: "600", fontSize: 17 }}>{l.addressLine}</P>
              {l.municipality && <P muted>{l.municipality}</P>}
            </Row>
            <P>
              {money(l.priceCents)} · {l.propertyType ?? "type ?"} · {l.beds ?? "?"}
              {l.bedsPlus ? `+${l.bedsPlus}` : ""} bd · {l.baths ?? "?"} ba{l.condoFeeMonthlyCents ? ` · ${money(l.condoFeeMonthlyCents)}/mo fees` : ""}
            </P>
            <Row wrap>
              {l.status === "withdrawn" && <Chip label="Withdrawn" tone="warn" />}
              {f?.failReasons.map((r) => <Chip key={r.label} label={r.code === "over_max_price" ? "Over max price" : `Fails: ${r.label}`} tone="danger" />)}
              {f && f.status === "ranked" && f.unverifiedMustHaves.length > 0 && <Chip label={`${f.unverifiedMustHaves.length} must-have(s) to check on site`} tone="warn" />}
              {f && f.status === "ranked" && !f.unverifiedMustHaves.length && <Chip label="Meets must-haves" tone="ok" />}
              {l.mlsNumber && <Chip label={`MLS® ${l.mlsNumber}`} />}
            </Row>
            {!isRealtor && l.status === "shared" && (
              <Row wrap>
                {(["want", "maybe", "pass"] as const).map((st) => (
                  <Chip key={st} label={st === "want" ? "Want to see" : st === "maybe" ? "Maybe" : "Pass"} selected={myVote === st} onPress={() => vote(l, st)} />
                ))}
              </Row>
            )}
            {others.length > 0 && <P muted>Partner: {others.map((o) => o.state).join(", ")}</P>}
            {l.sourceUrl && <Button title="Open listing page" kind="secondary" compact onPress={() => Linking.openURL(l.sourceUrl!)} />}
          </Card>
        );
      })}
    </Screen>
  );
}
