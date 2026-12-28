"use client";

// ====== Auth context (Phase 3) ======
//
// One provider for the whole app. Statuses are honest:
//   loading       — bootstrapping config/session
//   unavailable   — SUPABASE_ANON_KEY not set on the Worker yet
//   anon          — not signed in (public platform default)
//   authed        — signed in; identity verified server-side via /auth/me

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  fetchAuthConfig,
  getSupabaseClient,
  type AuthConfig,
} from "@/lib/auth-client";
import type { SupabaseClient } from "@supabase/supabase-js";

export interface AuthProfile {
  role: string;
  display_name: string | null;
  is_active: boolean;
}

export interface AuthMe {
  user: {
    id: string;
    email: string | null;
    email_confirmed: boolean;
    created_at: string;
    last_sign_in_at: string | null;
  };
  profile: AuthProfile | null;
}

type AuthStatus = "loading" | "unavailable" | "anon" | "authed";

interface AuthContextValue {
  status: AuthStatus;
  me: AuthMe | null;
  config: AuthConfig | null;
  refresh: () => Promise<void>;
  signOutAll: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function AuthProviderInner({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [me, setMe] = useState<AuthMe | null>(null);
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const mountedRef = useRef(true);

  const refresh = useCallback(async () => {
    const sb = await getSupabaseClient();
    if (!mountedRef.current) return;
    if (!sb) {
      const cfg = await fetchAuthConfig();
      if (!mountedRef.current) return;
      setConfig(cfg);
      setStatus("unavailable");
      return;
    }
    const { data } = await sb.auth.getSession();
    const session = data.session;
    if (!session?.access_token) {
      if (!mountedRef.current) return;
      setMe(null);
      setStatus("anon");
      return;
    }
    try {
      const res = await fetch("/api/v1/auth/me", {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: "no-store",
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        const body = (await res.json()) as AuthMe;
        setMe(body);
        setStatus("authed");
        return;
      }
      // Token rejected server-side (expired/revoked) -> honest anon state.
      setMe(null);
      setStatus("anon");
    } catch {
      if (!mountedRef.current) return;
      setMe(null);
      setStatus("anon");
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const first = setTimeout(() => void refresh(), 0);

    let unsubscribe: (() => void) | undefined;
    void (async () => {
      const sb = await getSupabaseClient();
      if (!sb || !mountedRef.current) return;
      const { data } = sb.auth.onAuthStateChange(() => {
        // Any auth event (SIGNED_IN, SIGNED_OUT, TOKEN_REFRESHED, ...)
        // re-verifies identity through the server.
        void refresh();
      });
      unsubscribe = () => data.subscription.unsubscribe();
    })();

    return () => {
      mountedRef.current = false;
      clearTimeout(first);
      unsubscribe?.();
    };
  }, [refresh]);

  const signOutAll = useCallback(async () => {
    const { signOut } = await import("@/lib/auth-client");
    await signOut("global");
    await refresh();
  }, [refresh]);

  const value = useMemo(
    () => ({ status, me, config, refresh, signOutAll }),
    [status, me, config, refresh, signOutAll],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  return <AuthProviderInner>{children}</AuthProviderInner>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
