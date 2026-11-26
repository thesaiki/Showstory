import { useCallback, useEffect, useState } from "react";
import { useRouter } from "expo-router";
import { Banner, Button, Card, Field, H1, H2, P, Row, Chip, Screen } from "../components/ui";
import { api, money } from "../lib/api";
import { useAuth } from "../lib/auth";
import { kv } from "../lib/storage";

interface StoryRow {
  id: string;
  title: string;
  status: string;
  maxPriceCents: number | null;
  role: "realtor" | "buyer";
  listingCount: number;
  buyerCount: number;
}

/** Realtor dashboard on web and tablet; a buyer sees the stories they belong to. */
export default function Stories() {
  const router = useRouter();
  const { signOut } = useAuth();
  const [stories, setStories] = useState<StoryRow[] | null>(null);
  const [isRealtor, setIsRealtor] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [brokerage, setBrokerage] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api<{ stories: StoryRow[] }>("GET", "/v1/stories");
      setStories(r.stories);
      await kv.set("stories", r.stories);
      const me = await api<{ realtor: unknown }>("GET", "/v1/me").catch(() => null);
      setIsRealtor(Boolean(me?.realtor));
    } catch (e) {
      setStories((await kv.get<StoryRow[]>("stories")) ?? []);
      setError("Offline. Showing saved stories.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    setBusy(true);
    try {
      const dollars = Number(maxPrice.replace(/[^\d.]/g, ""));
      const r = await api<{ id: string }>("POST", "/v1/stories", { title: title.trim(), maxPriceCents: dollars ? Math.round(dollars * 100) : null });
      setTitle("");
      setMaxPrice("");
      router.push(`/story/${r.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the story");
    } finally {
      setBusy(false);
    }
  };

  const becomeRealtor = async () => {
    setBusy(true);
    try {
      await api("POST", "/v1/realtors/me", { brokerageName: brokerage.trim() });
      setIsRealtor(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Row>
        <H1>Stories</H1>
        <Row gap={8}>
          <Button title="Refresh" kind="secondary" compact onPress={load} />
          <Button title="Sign out" kind="secondary" compact onPress={signOut} />
        </Row>
      </Row>
      {error && <Banner text={error} onDismiss={() => setError(null)} />}
      {stories === null && <P muted>Loading…</P>}
      {stories?.length === 0 && <P muted>{isRealtor ? "No stories yet. Create one for each buyer household." : "You're not in any story yet. Open the invitation link your realtor emailed you."}</P>}
      {stories?.map((s) => (
        <Card key={s.id} onPress={() => router.push(`/story/${s.id}`)} label={`Open ${s.title}`}>
          <Row wrap>
            <P style={{ fontWeight: "600", fontSize: 17 }}>{s.title}</P>
            <Chip label={s.role === "realtor" ? "You run this story" : "Buyer"} />
            {s.status === "archived" && <Chip label="Archived" tone="warn" />}
          </Row>
          <P muted>
            {s.buyerCount} buyer{s.buyerCount === 1 ? "" : "s"} · {s.listingCount} listing{s.listingCount === 1 ? "" : "s"} · max {money(s.maxPriceCents)}
          </P>
        </Card>
      ))}

      {isRealtor && (
        <Card>
          <H2>New buyer story</H2>
          <Field label="Household name" placeholder="e.g. Priya & Jordan" value={title} onChangeText={setTitle} />
          <Field label="Max price (CAD)" placeholder="1,200,000" value={maxPrice} onChangeText={setMaxPrice} keyboardType="numeric" inputMode="numeric" />
          <Button title="Create story" busy={busy} disabled={!title.trim()} onPress={create} />
        </Card>
      )}
      {isRealtor === false && stories?.length === 0 && (
        <Card>
          <H2>Are you a realtor?</H2>
          <P muted>Set up your realtor account to create stories for your clients.</P>
          <Field label="Brokerage" value={brokerage} onChangeText={setBrokerage} />
          <Button title="I'm a realtor" kind="secondary" busy={busy} disabled={!brokerage.trim()} onPress={becomeRealtor} />
        </Card>
      )}
    </Screen>
  );
}
