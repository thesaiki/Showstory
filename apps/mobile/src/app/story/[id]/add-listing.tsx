import { useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Banner, Button, Card, Chip, Field, H1, H2, P, Row, Screen } from "../../../components/ui";
import { api, money, newKey } from "../../../lib/api";

type Preview = Record<string, string | number | boolean | null>;

const FIELDS: Array<{ key: string; label: string; kind: "text" | "money" | "int" | "num" | "bool" }> = [
  { key: "addressLine", label: "Address", kind: "text" },
  { key: "municipality", label: "City", kind: "text" },
  { key: "postalCode", label: "Postal code", kind: "text" },
  { key: "mlsNumber", label: "MLS® number", kind: "text" },
  { key: "priceCents", label: "List price ($)", kind: "money" },
  { key: "propertyType", label: "Property type", kind: "text" },
  { key: "beds", label: "Bedrooms", kind: "int" },
  { key: "bedsPlus", label: "+ bedrooms (basement etc.)", kind: "int" },
  { key: "baths", label: "Bathrooms", kind: "num" },
  { key: "taxesAnnualCents", label: "Annual property tax ($)", kind: "money" },
  { key: "taxesYear", label: "Tax year", kind: "int" },
  { key: "condoFeeMonthlyCents", label: "Condo / maintenance fee per month ($)", kind: "money" },
  { key: "parkingSpaces", label: "Parking spaces", kind: "int" },
  { key: "sqftRange", label: "Square footage", kind: "text" },
];

const show = (k: string, v: Preview[string]) => (v == null ? "" : FIELDS.find((f) => f.key === k)?.kind === "money" ? String((v as number) / 100) : String(v));
function parse(kind: string, s: string) {
  const t = s.trim();
  if (!t) return null;
  if (kind === "money") return Math.round(Number(t.replace(/[^\d.]/g, "")) * 100) || null;
  if (kind === "int") return Number.parseInt(t, 10);
  if (kind === "num") return Number(t);
  return t;
}

/**
 * Paste an MLS client report or a listing link; review the extracted facts; share.
 * Only facts are kept. Photos and remarks stay on the listing's own page.
 */
export default function AddListing() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [input, setInput] = useState("");
  const [source, setSource] = useState<"paste" | "url" | "manual">("manual");
  const [form, setForm] = useState<Record<string, string>>({});
  const [garage, setGarage] = useState<boolean | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per "Share" intent, so a double tap or a retry can't share the house twice.
  const [shareKey, setShareKey] = useState(newKey);

  const extract = async () => {
    setBusy(true);
    setError(null);
    try {
      const isUrl = /^https?:\/\/\S+$/i.test(input.trim());
      const r = await api<{ source: "paste" | "url"; preview: Preview; missing: string[] }>("POST", `/v1/stories/${id}/listings/import`, isUrl ? { url: input.trim() } : { text: input }, { idempotencyKey: null });
      setSource(r.source);
      setForm(Object.fromEntries(FIELDS.map((f) => [f.key, show(f.key, r.preview[f.key] ?? null)])));
      setGarage((r.preview.garage as boolean | null) ?? null);
      setSourceUrl((r.preview.sourceUrl as string | null) ?? null);
      setMissing(r.missing);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read that");
    } finally {
      setBusy(false);
    }
  };

  const share = async () => {
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { source, sourceUrl, garage };
      for (const f of FIELDS) {
        const v = parse(f.kind, form[f.key] ?? "");
        if (v !== null && !(typeof v === "number" && Number.isNaN(v))) body[f.key] = v;
      }
      const r = await api<{ duplicate: boolean }>("POST", `/v1/stories/${id}/listings`, body, { idempotencyKey: shareKey });
      setShareKey(newKey());
      if (r.duplicate) setError("This home is already in the story.");
      else router.back();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not share");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <H1>Add a listing</H1>
      <P muted>Paste the text of an MLS client report, or a realtor.ca or brokerage link. We keep the facts only. Photos and descriptions stay on the listing page, and links are never fetched.</P>
      {error && <Banner text={error} tone="danger" onDismiss={() => setError(null)} />}
      <Field label="Paste listing text or link" value={input} onChangeText={setInput} multiline style={{ minHeight: 120, textAlignVertical: "top" }} />
      <Row wrap>
        <Button title="Extract details" busy={busy} disabled={!input.trim()} onPress={extract} />
        <Button title="Enter by hand" kind="secondary" onPress={() => { setSource("manual"); setForm({}); setMissing([]); }} />
      </Row>

      <Card>
        <H2>Check before sharing</H2>
        {missing.length > 0 && <Banner text={`Please fill in: ${missing.map((m) => FIELDS.find((f) => f.key === m)?.label ?? m).join(", ")}`} />}
        {FIELDS.map((f) => (
          <Field key={f.key} label={f.label} value={form[f.key] ?? ""} onChangeText={(v) => setForm((s) => ({ ...s, [f.key]: v }))} keyboardType={f.kind === "text" ? "default" : "numeric"} />
        ))}
        <P muted>Garage</P>
        <Row>
          <Chip label="Yes" selected={garage === true} onPress={() => setGarage(true)} />
          <Chip label="No" selected={garage === false} onPress={() => setGarage(false)} />
          <Chip label="Unknown" selected={garage === null} onPress={() => setGarage(null)} />
        </Row>
        {form.priceCents ? <P muted>Price {money(parse("money", form.priceCents) as number)}</P> : null}
        <Button title="Share with buyers" busy={busy} disabled={(form.addressLine ?? "").trim().length < 3} onPress={share} />
      </Card>
    </Screen>
  );
}
