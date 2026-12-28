import { jsonCors, optionsCors } from "@/lib/cors";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export function OPTIONS() {
  return optionsCors();
}

/**
 * Public auth bootstrap for the browser.
 *
 * The Supabase anon/publishable key is NOT a secret (it is designed to ship
 * in browsers; Row Level Security is the real protection). The service key
 * NEVER crosses this boundary — it stays in Worker env vars.
 *
 * If SUPABASE_ANON_KEY is not set on the Worker, `hasAnonKey: false` is
 * returned and the UI disables auth honestly (no fake states).
 */
export async function GET() {
  const url = process.env.SUPABASE_URL?.trim() || "";
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim() || "";

  return jsonCors({
    configured: Boolean(url && anonKey),
    supabaseUrl: url || null,
    // Publishable by design; RLS protects the data.
    supabaseAnonKey: anonKey || null,
    hasAnonKey: Boolean(anonKey),
  });
}
