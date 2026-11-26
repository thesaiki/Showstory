import { useState } from "react";
import { useLocalSearchParams } from "expo-router";
import { uuidv7, type Rule } from "@showstory/domain";
import { Banner, Button, Card, Chip, Field, H1, H2, P, Row, Screen, SyncStatus } from "../../../components/ui";
import { useStory, type Criterion } from "../../../lib/story-data";

/** Presets become rules the app can check automatically; free text is checked on site. */
const PRESETS: Array<{ key: string; ask?: { label: string; dflt: string }; name: (n: number) => string; rule: (n: number) => Rule }> = [
  { key: "beds", ask: { label: "Bedrooms", dflt: "3" }, name: (n) => `${n}+ bedrooms`, rule: (n) => ({ field: "beds", op: ">=", value: n }) },
  { key: "baths", ask: { label: "Bathrooms", dflt: "2" }, name: (n) => `${n}+ bathrooms`, rule: (n) => ({ field: "baths", op: ">=", value: n }) },
  { key: "parking", ask: { label: "Parking spaces", dflt: "1" }, name: (n) => `${n}+ parking`, rule: (n) => ({ field: "parkingSpaces", op: ">=", value: n }) },
  { key: "garage", name: () => "Garage", rule: () => ({ field: "garage", op: "truthy" }) },
  { key: "detached", name: () => "Detached house", rule: () => ({ field: "propertyType", op: "==", value: "Detached" }) },
  { key: "freehold", name: () => "Not a condo", rule: () => ({ field: "propertyType", op: "in", value: ["Detached", "Semi-Detached", "Att/Row/Townhouse", "Link", "Duplex", "Triplex", "Bungalow"] }) },
];

export default function Criteria() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { snap, online, pending, error, clearError, write } = useStory(id);
  const [kind, setKind] = useState<"must" | "nice">("must");
  const [text, setText] = useState("");
  const [num, setNum] = useState<Record<string, string>>({});
  const isBuyer = snap.role === "buyer";
  const list = Object.values(snap.criteria).filter((c) => !c.deletedAt).sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));

  const add = (label: string, rule: Rule | null, presetKey: string | null) => {
    const cid = uuidv7();
    const c: Criterion = { id: cid, kind, label, rule, sortOrder: list.length, deletedAt: null };
    return write([{ entity: "criterion", op: "upsert", entityId: cid, baseVersion: null, payload: { storyId: id, kind, label, rule, presetKey, sortOrder: c.sortOrder } }], (s) => ({ ...s, criteria: { ...s.criteria, [cid]: c } }));
  };
  const remove = (c: Criterion) =>
    write([{ entity: "criterion", op: "delete", entityId: c.id, baseVersion: null, payload: { storyId: id } }], (s) => ({ ...s, criteria: { ...s.criteria, [c.id]: { ...c, deletedAt: new Date().toISOString() } } }));
  const weigh = (c: Criterion, w: number) =>
    write([{ entity: "criterion_weight", op: "upsert", entityId: c.id, baseVersion: null, payload: { criterionId: c.id, weight: w } }], (s) => ({ ...s, myWeights: { ...s.myWeights, [c.id]: w } }));

  const section = (k: "must" | "nice") => (
    <>
      <H2>{k === "must" ? "Must-haves (a home that fails one drops out)" : "Good-to-haves (you weight each one)"}</H2>
      {!list.some((c) => c.kind === k) && <P muted>None yet.</P>}
      {list.filter((c) => c.kind === k).map((c) => (
        <Card key={c.id}>
          <Row wrap>
            <P style={{ fontWeight: "600" }}>{c.label}</P>
            <Chip label={c.rule ? "Checked automatically" : "Checked on site"} />
          </Row>
          {k === "nice" && isBuyer && (
            <>
              <P muted>How much does this matter to you? (only you see your weights)</P>
              <Row wrap>
                {[0, 1, 2, 3, 4, 5].map((w) => (
                  <Chip key={w} label={w === 0 ? "Not at all" : String(w)} selected={(snap.myWeights[c.id] ?? 0) === w} onPress={() => weigh(c, w)} />
                ))}
              </Row>
            </>
          )}
          <Button title="Remove" kind="danger" compact onPress={() => remove(c)} />
        </Card>
      ))}
    </>
  );

  return (
    <Screen>
      <H1>What matters</H1>
      <SyncStatus online={online} pending={pending} />
      {error && <Banner text={error} tone="danger" onDismiss={clearError} />}
      {section("must")}
      {section("nice")}

      <Card>
        <H2>Add an item</H2>
        <Row>
          <Chip label="Must-have" selected={kind === "must"} onPress={() => setKind("must")} />
          <Chip label="Good-to-have" selected={kind === "nice"} onPress={() => setKind("nice")} />
        </Row>
        <P muted>Quick picks</P>
        {PRESETS.map((p) => {
          const n = Number(num[p.key] ?? p.ask?.dflt ?? 0);
          return (
            <Row key={p.key} wrap>
              {p.ask && <Field label={p.ask.label} value={num[p.key] ?? p.ask.dflt} onChangeText={(v) => setNum((s) => ({ ...s, [p.key]: v.replace(/\D/g, "") }))} keyboardType="number-pad" style={{ width: 80 }} />}
              <Button title={`Add "${p.name(n)}"`} kind="secondary" compact onPress={() => void add(p.name(n), p.rule(n), p.key)} />
            </Row>
          );
        })}
        <Field label="Or describe it in your own words" placeholder="e.g. Quiet street, south-facing backyard" value={text} onChangeText={setText} />
        <Button title="Add" disabled={!text.trim()} onPress={() => { void add(text.trim(), null, null); setText(""); }} />
      </Card>
    </Screen>
  );
}
