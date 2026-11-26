import { useCallback, useEffect, useState } from "react";
import { Platform } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { Banner, Button, Card, Chip, H1, H2, P, Row, Screen } from "../../../components/ui";
import { api } from "../../../lib/api";

interface Home {
  listingId: string;
  addressLine?: string;
  status: "ranked" | "failed";
  rank: number | null;
  failReasons: Array<{ label: string; code: string }>;
  unverifiedMustHaves: string[];
  scores: Record<string, number | null>;
  combined: number | null;
  disagreements: Array<{ kind: string; label: string; values: Record<string, string | number | boolean> }>;
}
interface Ranking {
  buyers: Array<{ userId: string; displayName: string | null }>;
  homes: Home[];
}

const pct = (x: number | null | undefined) => (x == null ? "—" : `${Math.round(x * 100)}`);

export default function RankingScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [data, setData] = useState<Ranking | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<Ranking>("GET", `/v1/stories/${id}/ranking`).then(setData).catch((e) => setError(e.message)), [id]);
  useEffect(() => {
    void load();
  }, [load]);

  const name = (uid: string) => data?.buyers.find((b) => b.userId === uid)?.displayName ?? "Buyer";
  const ranked = data?.homes.filter((h) => h.status === "ranked") ?? [];
  const failed = data?.homes.filter((h) => h.status === "failed") ?? [];

  const exportCsv = async () => {
    const csv = await api<string>("GET", `/v1/stories/${id}/export.csv`, undefined, { raw: true });
    if (Platform.OS === "web") {
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = "showingstory-export.csv";
      a.click();
      URL.revokeObjectURL(url);
    } else setError("Export to Excel from the web app on your computer.");
  };

  return (
    <Screen>
      <H1>Ranking</H1>
      <P muted>Homes you've viewed, scored by each buyer's own weights. 100 = best on everything that buyer cares about.</P>
      {error && <Banner text={error} tone="danger" onDismiss={() => setError(null)} />}
      <Row wrap>
        <Button title="Refresh" kind="secondary" compact onPress={load} />
        <Button title="Export to Excel (CSV)" kind="secondary" compact onPress={exportCsv} />
      </Row>
      {data && !data.homes.length && <P muted>No homes viewed yet. Rankings appear after the first showing.</P>}
      {ranked.map((h) => (
        <Card key={h.listingId}>
          <Row wrap>
            <Chip label={`#${h.rank}`} selected />
            <P style={{ fontWeight: "600", fontSize: 17 }}>{h.addressLine}</P>
          </Row>
          <Row wrap>
            <Chip label={`Together ${pct(h.combined)}`} tone="ok" />
            {Object.entries(h.scores).map(([uid, s]) => (
              <Chip key={uid} label={`${name(uid)} ${pct(s)}`} />
            ))}
          </Row>
          {h.unverifiedMustHaves.length > 0 && <P muted>{h.unverifiedMustHaves.length} must-have(s) not yet checked.</P>}
          {h.disagreements.map((d, i) => (
            <Banner
              key={i}
              text={
                d.kind === "score"
                  ? `You disagree overall: ${Object.entries(d.values).map(([u, v]) => `${name(u)} ${pct(v as number)}`).join(" vs ")}`
                  : d.kind === "must_have"
                    ? `${d.label}: ${Object.entries(d.values).map(([u, v]) => `${name(u)} says ${v ? "yes" : "no"}`).join(", ")}`
                    : `${d.label}: ${Object.entries(d.values).map(([u, v]) => `${name(u)} rated it ${v}`).join(", ")}`
              }
            />
          ))}
        </Card>
      ))}
      {failed.length > 0 && <H2>Didn't meet a must-have</H2>}
      {failed.map((h) => (
        <Card key={h.listingId} style={{ opacity: 0.75 }}>
          <P style={{ fontWeight: "600" }}>{h.addressLine}</P>
          <Row wrap>
            {h.failReasons.map((r) => (
              <Chip key={r.label} label={r.code === "over_max_price" ? "Over max price" : `Fails: ${r.label}`} tone="danger" />
            ))}
          </Row>
        </Card>
      ))}
    </Screen>
  );
}
