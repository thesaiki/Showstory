import { useState } from "react";
import { useRouter } from "expo-router";
import { Banner, Button, Field, H1, P, Screen } from "../components/ui";
import { useAuth } from "../lib/auth";

export default function SignIn() {
  const { requestCode, verify } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <H1>ShowingStory</H1>
      <P muted>Your home search, shared with your realtor. No passwords: we email you a 6-digit code.</P>
      {error && <Banner text={error} tone="danger" />}
      <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" inputMode="email" editable={!sent} />
      {!sent ? (
        <Button title="Email me a code" busy={busy} disabled={!/\S+@\S+\.\S+/.test(email)} onPress={() => run(async () => { await requestCode(email.trim()); setSent(true); })} />
      ) : (
        <>
          <Field label="6-digit code" value={code} onChangeText={(v) => setCode(v.replace(/\D/g, "").slice(0, 6))} keyboardType="number-pad" inputMode="numeric" autoComplete="one-time-code" />
          <Button title="Sign in" busy={busy} disabled={code.length !== 6} onPress={() => run(async () => { await verify(email.trim(), code); router.replace("/"); })} />
          <Button title="Use a different email" kind="secondary" onPress={() => { setSent(false); setCode(""); }} />
        </>
      )}
    </Screen>
  );
}
