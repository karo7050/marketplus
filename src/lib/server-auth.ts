// ====== Server-side identity verification (Worker runtime) ======
//
// Verifies a Supabase access token by introspecting it against the Auth
// server (GET /auth/v1/user). A token is trusted ONLY if the Auth server
// answers 200 — we never decode-and-trust a JWT locally, so expired,
// revoked, or forged tokens all fail closed.
//
// The service key is used as the `apikey` header (project identifier +
// service role) while the user's token rides the `Authorization` header.
// This endpoint pair was verified live against the production project
// during Phase 3 (create user -> password grant -> introspect -> delete).

const SUPABASE_URL = process.env.SUPABASE_URL?.trim() || "";
const SERVICE_KEY =
  process.env.SUPABASE_SERVICE_KEY?.trim() ||
  process.env.SUPABASE_ANON_KEY?.trim() ||
  "";

export interface AuthUser {
  id: string;
  email: string | null;
  email_confirmed: boolean;
  phone: string | null;
  created_at: string;
  last_sign_in_at: string | null;
  app_metadata: Record<string, unknown>;
  user_metadata: Record<string, unknown>;
}

export function extractBearerToken(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  const token = match?.[1]?.trim();
  if (!token || token.length < 20 || token.length > 4096) return null;
  return token;
}

/** Introspect an access token. Returns the user when valid, else null. */
export async function verifyAccessToken(
  token: string,
): Promise<AuthUser | null> {
  if (!SUPABASE_URL || !SERVICE_KEY) return null;
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const user = (await res.json()) as Partial<AuthUser> & { id?: string };
    if (!user?.id || !/^[0-9a-f-]{36}$/i.test(user.id)) return null;
    return {
      id: user.id,
      email: user.email ?? null,
      email_confirmed: Boolean(user.email_confirmed ?? true),
      phone: user.phone ?? null,
      created_at: user.created_at ?? "",
      last_sign_in_at: user.last_sign_in_at ?? null,
      app_metadata: user.app_metadata ?? {},
      user_metadata: user.user_metadata ?? {},
    };
  } catch {
    return null;
  }
}
