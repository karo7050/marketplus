import { jsonCors, optionsCors } from "@/lib/cors";
import { getSupabase, isSupabaseConfigured } from "@/lib/scanner-data";
import { extractBearerToken, verifyAccessToken } from "@/lib/server-auth";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export function OPTIONS() {
  return optionsCors();
}

interface ProfileRow {
  role: string;
  display_name: string | null;
  is_active: boolean;
}

/**
 * GET /api/v1/auth/me
 * Authorization: Bearer <supabase access token>
 *
 * Verifies the token server-side (never trusts the client) and returns the
 * verified identity + profile role. 401 with an honest reason otherwise.
 */
export async function GET(request: Request) {
  const token = extractBearerToken(request.headers.get("Authorization"));
  if (!token) {
    return jsonCors(
      { authenticated: false, error: "No bearer token provided" },
      { status: 401 },
    );
  }

  const user = await verifyAccessToken(token);
  if (!user) {
    return jsonCors(
      { authenticated: false, error: "Invalid or expired token" },
      { status: 401 },
    );
  }

  // Profile lookup via service key (server-side; RLS unaffected).
  let profile: ProfileRow | null = null;
  if (isSupabaseConfigured()) {
    const supabase = getSupabase();
    if (supabase) {
      const { data } = await supabase
        .from("profiles")
        .select("role, display_name, is_active")
        .eq("id", user.id)
        .maybeSingle();
      profile = (data as ProfileRow | null) ?? null;
    }
  }

  return jsonCors({
    authenticated: true,
    user: {
      id: user.id,
      email: user.email,
      email_confirmed: user.email_confirmed,
      created_at: user.created_at,
      last_sign_in_at: user.last_sign_in_at,
    },
    profile: profile
      ? {
          role: profile.role,
          display_name: profile.display_name,
          is_active: profile.is_active,
        }
      : // Profile row may briefly lag the signup trigger — never invent one.
        null,
  });
}
