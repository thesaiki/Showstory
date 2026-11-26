import { useEffect, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Banner, Button, Card, Field, H1, P, Screen } from "../../components/ui";
import { api } from "../../lib/api";

interface Consent {
  version: string;
  operator: string;
  text: string;
  sha256: string;
}

/** Accepting an invitation records the buyer's written consent (TRESA s.12, PIPEDA). */
export default function AcceptInvite() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const router = useRouter();
  const [consent, setConsent] = useState<Consent | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Consent>("GET", "/v1/consent").then(setConsent).catch((e) => setError(e.message));
  }, []);

  const accept = async () => {
    if (!consent) return;
    setBusy(true);
    try {
      const r = await api<{ storyId: string }>("POST", `/v1/invitations/${token}/accept`, { consentVersion: consent.version, consentSha256: consent.sha256, displayName: name.trim() || undefined });
      router.replace(`/story/${r.storyId}`);
    } catch (e) {
      const body = (e as { body?: { consent?: Consent } }).body;
      if (body?.consent) {
        setConsent(body.consent);
        setError("The consent text was updated. Please read it again.");
      } else setError(e instanceof Error ? e.message : "Could not join");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <H1>Join your home search</H1>
      {error && <Banner text={error} tone="danger" />}
      {consent && (
        <Card>
          <P style={{ fontWeight: "600" }}>Before you join</P>
          <P>{consent.text}</P>
          <P muted>Consent version {consent.version}</P>
        </Card>
      )}
      <Field label="Your first name (shown to your partner and realtor)" value={name} onChangeText={setName} autoComplete="given-name" />
      <Button title="I agree, join the story" busy={busy} disabled={!consent} onPress={accept} />
    </Screen>
  );
}
