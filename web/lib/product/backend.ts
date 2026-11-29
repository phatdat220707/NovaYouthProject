import { env } from "cloudflare:workers";
import { isSafePublishableKey, normalizeSupabaseUrl } from "./policy";

export function setting(name: string) {
  return (
    (env as unknown as Record<string, string | undefined>)[name] ||
    process.env[name] ||
    ""
  );
}
const supabaseUrl = () => normalizeSupabaseUrl(setting("SUPABASE_URL"));
export function configured() {
  const secret = setting("SUPABASE_SECRET_KEY");
  return (
    !!supabaseUrl() &&
    !!secret.trim() &&
    isSafePublishableKey(setting("SUPABASE_PUBLISHABLE_KEY"), secret)
  );
}
export function publicConfig() {
  if (!configured()) return { ready: false, url: "", key: "" };
  return {
    ready: true,
    url: supabaseUrl(),
    key: setting("SUPABASE_PUBLISHABLE_KEY").trim(),
  };
}
function headers() {
  const key = setting("SUPABASE_SECRET_KEY").trim();
  return {
    apikey: key,
    ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}),
  };
}
export async function db(path: string, method = "GET", body?: unknown) {
  const result = await fetch(supabaseUrl() + "/rest/v1/" + path, {
    method,
    headers: {
      ...headers(),
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!result.ok) {
    const error = (await result.json().catch(() => ({}))) as { code?: string };
    if (["P0001", "23505"].includes(error.code || ""))
      throw Object.assign(
        new Error(
          "This observation was already reviewed or the record changed. Refresh and try again.",
        ),
        { status: 409 },
      );
    throw new Error("Database operation unavailable.");
  }
  const raw = await result.text();
  return raw ? JSON.parse(raw) : null;
}
export async function identity(req: Request) {
  const authorization = req.headers.get("authorization") || "";
  if (!/^Bearer [A-Za-z0-9._-]+$/i.test(authorization)) return null;
  const result = await fetch(supabaseUrl() + "/auth/v1/user", {
    headers: {
      apikey: setting("SUPABASE_PUBLISHABLE_KEY").trim(),
      Authorization: authorization,
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (result.status === 401 || result.status === 403) return null;
  if (!result.ok) throw new Error("Authentication temporarily unavailable.");
  const user = (await result.json()) as {
    id: string;
    email?: string;
    email_confirmed_at?: string;
  };
  return user.email_confirmed_at ? user : null;
}
export async function storePhoto(key: string, bytes: Uint8Array, mime: string) {
  const response = await fetch(
    supabaseUrl() + "/storage/v1/object/facility-evidence/" + key,
    {
      method: "POST",
      headers: { ...headers(), "Content-Type": mime, "x-upsert": "false" },
      body: bytes as BodyInit,
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (!response.ok) throw new Error("Photo storage unavailable.");
}
export async function deletePhoto(key: string) {
  try {
    const response = await fetch(
      supabaseUrl() + "/storage/v1/object/facility-evidence",
      {
        method: "DELETE",
        headers: { ...headers(), "Content-Type": "application/json" },
        body: JSON.stringify({ prefixes: [key] }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}
export async function readPhoto(key: string) {
  return fetch(
    supabaseUrl() + "/storage/v1/object/authenticated/facility-evidence/" + key,
    { headers: headers(), signal: AbortSignal.timeout(15_000) },
  );
}
