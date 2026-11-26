import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { onSessionEnded, restoreSession, signInWithCode, signOut as apiSignOut, api } from "./api";

interface AuthState {
  ready: boolean;
  userId: string | null;
  requestCode(email: string): Promise<void>;
  verify(email: string, code: string): Promise<void>;
  signOut(): Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [userId, setUserId] = useState<string | null>(null);

  useEffect(() => {
    onSessionEnded(() => setUserId(null));
    restoreSession()
      .then(setUserId)
      .catch(() => setUserId(null))
      .finally(() => setReady(true));
  }, []);

  const value: AuthState = {
    ready,
    userId,
    async requestCode(email) {
      await api("POST", "/v1/auth/code", { email }, { idempotencyKey: null });
    },
    async verify(email, code) {
      setUserId(await signInWithCode(email, code));
    },
    async signOut() {
      await apiSignOut();
      setUserId(null);
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}
