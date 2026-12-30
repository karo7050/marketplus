import { jsonCors, optionsCors } from "@/lib/cors";
import { fetchAgentIntelligence } from "@/lib/platform-data";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function OPTIONS() {
  return optionsCors();
}

/**
 * GET /api/v1/agents/runs — Agent Intelligence feed (P5).
 * Latest agent_runs rows from the deterministic six-agent pipeline
 * (migration 0012). Missing migration → { available: false } honestly.
 */
export async function GET() {
  try {
    const data = await fetchAgentIntelligence(50);
    return jsonCors(data);
  } catch (err) {
    return jsonCors(
      { error: err instanceof Error ? err.message : "Failed to load agent runs" },
      { status: 500 },
    );
  }
}
