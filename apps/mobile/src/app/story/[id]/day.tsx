import { useCallback, useEffect, useRef, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Banner, Button, Card, Chip, Field, H1, P, Row, Screen } from "../../../components/ui";
import { api } from "../../../lib/api";
import { useStory } from "../../../lib/story-data";

interface Stop {
  id: string;
  position: number;
  addressLine?: string;
  startsAt: string;
  endsAt: string;
  driveMinutesFromPrevious: number | null;
  slackMinutes: number | null;
  warning: "overlap" | "tight" | "late" | null;
  buyers: Array<{ userId: string; displayName: string | null; overallRating: string | null; summary: string | null }>;
}

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" });

/** The day's route in booked order, with travel warnings, and each buyer's summary as the recap. */
export default function Day() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { snap } = useStory(id);
  const next = Object.values(snap.showings).map((s) => s.startsAt).sort().find((s) => s >= new Date().toISOString().slice(0, 10));
  const [date, setDateState] = useState(next?.slice(0, 10) ?? new Date().toISOString().slice(0, 10));
  const [stops, setStops] = useState<Stop[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const touched = useRef(false);
  const setDate = (d: string) => {
    touched.current = true;
    setDateState(d);
  };

  // Jump to the next booked day once cached showings load, unless the user picked a date.
  useEffect(() => {
    if (next && !touched.current) setDateState(next.slice(0, 10));
  }, [next]);

  const load = useCallback(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    api<{ stops: Stop[] }>("GET", `/v1/stories/${id}/day?date=${date}`).then((r) => setStops(r.stops)).catch((e) => setError(e.message));
  }, [id, date]);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <Screen>
      <H1>Showing day</H1>
      {error && <Banner text={error} tone="danger" onDismiss={() => setError(null)} />}
      <Row>
        <Field label="Date (YYYY-MM-DD)" value={date} onChangeText={setDate} style={{ width: 160 }} />
      </Row>
      {stops?.length === 0 && <P muted>No showings booked that day.</P>}
      {stops?.map((s) => (
        <Card key={s.id}>
          <Row wrap>
            <Chip label={String(s.position)} selected />
            <P style={{ fontWeight: "600" }}>{s.addressLine}</P>
            <P muted>
              {time(s.startsAt)}–{time(s.endsAt)}
            </P>
          </Row>
          {s.warning === "late" && <Banner tone="danger" text={`Drive takes ${s.driveMinutesFromPrevious} min but there are only ${(s.slackMinutes ?? 0) + (s.driveMinutesFromPrevious ?? 0)} min between showings.`} />}
          {s.warning === "tight" && <Banner text={`Tight: ${s.slackMinutes} min to spare after a ${s.driveMinutesFromPrevious}-min drive.`} />}
          {s.warning === "overlap" && <Banner tone="danger" text="Overlaps the previous showing." />}
          {s.buyers.map((b) => (
            <P key={b.userId}>
              <P style={{ fontWeight: "600" }}>{b.displayName ?? "Buyer"}: </P>
              {b.overallRating ?? "no rating"}
              {b.summary ? `. "${b.summary}"` : ""}
            </P>
          ))}
          {snap.role === "buyer" && <Button title="Capture" compact onPress={() => router.push(`/capture/${s.id}?storyId=${id}`)} />}
        </Card>
      ))}
    </Screen>
  );
}
