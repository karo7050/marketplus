import { jsonCors, optionsCors } from "@/lib/cors";
import { agentsStatus } from "@/lib/platform-data";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function OPTIONS() {
  return optionsCors();
}

/**
 * GET /api/v1/agents/status — real console data for the agent fleet:
 * GitHub Actions runs per workflow, scan_log rows, the monitor agent's
 * committed watchlist state, and news ingestion throughput (24h).
 */
export async function GET() {
  try {
    const data = await agentsStatus();
    return jsonCors(data);
  } catch (err) {
    return jsonCors(
      { error: err instanceof Error ? err.message : "Failed to load agent status" },
      { status: 500 },
    );
  }
}
