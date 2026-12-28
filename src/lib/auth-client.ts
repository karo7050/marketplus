// ====== Browser-side Supabase auth client (Phase 3) ======
//
// Bootstraps config from /api/v1/auth/config (the anon key is publishable
// by design — RLS is the real protection). If SUPABASE_ANON_KEY is not set
// on the Worker yet, auth is honestly reported unavailable.

import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";

export type AuthConfig = {
  configured: boolean;
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  hasAnonKey: boolean;
};

let configPromise: Promise<AuthConfig> | null = null;
let client: SupabaseClient | null = null;
let clientConfig: AuthConfig | null = null;

export function fetchAuthConfig(): Promise<AuthConfig> {
  if (!configPromise) {
    configPromise = fetch("/api/v1/auth/config", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("config fetch failed"))))
      .then((data: AuthConfig) => data)
      .catch(() => ({
        configured: false,
        supabaseUrl: null,
        supabaseAnonKey: null,
        hasAnonKey: false,
      }));
  }
  return configPromise;
}

/** Lazily builds one shared client. Returns null when auth is unavailable. */
export async function getSupabaseClient(): Promise<SupabaseClient | null> {
  if (client && clientConfig?.configured) return client;
  const cfg = await fetchAuthConfig();
  if (!cfg.configured || !cfg.supabaseUrl || !cfg.supabaseAnonKey) return null;
  if (!client || clientConfig?.supabaseUrl !== cfg.supabaseUrl) {
    client = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: "mp-auth",
      },
    });
    clientConfig = cfg;
  }
  return client;
}

// ---------- typed auth actions (all honest about failures) ----------

export async function signInWithPassword(email: string, password: string) {
  const sb = await getSupabaseClient();
  if (!sb) throw new Error("Auth is not configured on the server yet");
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

/** Returns needsEmailConfirmation=true when the project requires email confirmation. */
export async function signUpWithPassword(email: string, password: string) {
  const sb = await getSupabaseClient();
  if (!sb) throw new Error("Auth is not configured on the server yet");
  const { data, error } = await sb.auth.signUp({ email, password });
  if (error) throw error;
  return { session: data.session, needsEmailConfirmation: !data.session };
}

export async function signOut(scope: "local" | "global" = "local") {
  const sb = await getSupabaseClient();
  if (!sb) return;
  const { error } = await sb.auth.signOut({ scope });
  if (error) throw error;
}

export async function sendPasswordReset(email: string) {
  const sb = await getSupabaseClient();
  if (!sb) throw new Error("Auth is not configured on the server yet");
  const { error } = await sb.auth.resetPasswordForEmail(email, {
    redirectTo: `${window.location.origin}/login?mode=update-password`,
  });
  if (error) throw error;
}

export async function updatePassword(newPassword: string) {
  const sb = await getSupabaseClient();
  if (!sb) throw new Error("Auth is not configured on the server yet");
  const { error } = await sb.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

export async function signInWithGoogle() {
  const sb = await getSupabaseClient();
  if (!sb) throw new Error("Auth is not configured on the server yet");
  const { data, error } = await sb.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: window.location.origin },
  });
  if (error) throw error;
  return data;
}

export type { Session };
