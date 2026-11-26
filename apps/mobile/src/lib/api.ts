import { uuidv7 } from "@showstory/domain";
import { API_URL } from "./config";
import { secrets } from "./storage";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body?: unknown) {
    super(message);
  }
}

let accessToken: string | null = null;
let onSignedOut: (() => void) | null = null;

export function setAccessToken(t: string | null) {
  accessToken = t;
}
export function onSessionEnded(fn: () => void) {
  onSignedOut = fn;
}

/** A fresh idempotency key per user action. Retries of that action must reuse it. */
export const newKey = () => uuidv7().replace(/-/g, "");

async function refresh(): Promise<boolean> {
  const rt = await secrets.get("refreshToken");
  if (!rt) return false;
  const r = await fetch(`${API_URL}/v1/auth/refresh`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refreshToken: rt }) });
  if (!r.ok) {
    await secrets.remove("refreshToken");
    return false;
  }
  const j = await r.json();
  accessToken = j.accessToken;
  await secrets.set("refreshToken", j.refreshToken);
  return true;
}

let refreshing: Promise<boolean> | null = null;

export async function api<T = unknown>(
  method: "GET" | "POST" | "PATCH" | "PUT",
  path: string,
  body?: unknown,
  opts: { idempotencyKey?: string | null; raw?: boolean } = {},
): Promise<T> {
  const send = () =>
    fetch(`${API_URL}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        ...(method !== "GET" && opts.idempotencyKey !== null ? { "idempotency-key": opts.idempotencyKey ?? newKey() } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  let r = await send();
  if (r.status === 401 && !path.startsWith("/v1/auth/")) {
    refreshing ??= refresh().finally(() => (refreshing = null));
    if (await refreshing) r = await send();
    else onSignedOut?.();
  }
  if (opts.raw) return (await r.text()) as T;
  const text = await r.text();
  const json = text ? JSON.parse(text) : null;
  if (!r.ok) throw new ApiError(r.status, json?.error ?? "error", json?.message ?? `Request failed (${r.status})`, json);
  return json as T;
}

export async function signInWithCode(email: string, code: string) {
  const j = await api<{ accessToken: string; refreshToken: string; userId: string }>("POST", "/v1/auth/verify", { email, code }, { idempotencyKey: null });
  accessToken = j.accessToken;
  await secrets.set("refreshToken", j.refreshToken);
  await secrets.set("userId", j.userId);
  return j.userId;
}

export async function restoreSession(): Promise<string | null> {
  const userId = await secrets.get("userId");
  if (!userId) return null;
  return (await refresh()) ? userId : null;
}

export async function signOut() {
  accessToken = null;
  await secrets.remove("refreshToken");
  await secrets.remove("userId");
}

export const money = (cents: number | null | undefined) =>
  cents == null ? "—" : new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD", maximumFractionDigits: 0 }).format(cents / 100);
