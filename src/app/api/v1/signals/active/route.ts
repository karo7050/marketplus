import { jsonCors, optionsCors } from "@/lib/cors";
import { scannerData } from "@/lib/scanner-data";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function OPTIONS() {
  return optionsCors();
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);

    // Bounded by default (500) — this endpoint previously had NO limit and
    // grew unbounded. ?limit= is clamped to 1..500.
    const parsed = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
    const limit = Number.isNaN(parsed) ? 500 : Math.min(500, Math.max(1, parsed));

    const signals = await scannerData.activeSignals(limit);
    return jsonCors({ signals, count: signals.length });
  } catch (err) {
    return jsonCors(
      { error: err instanceof Error ? err.message : "Failed to load active signals" },
      { status: 500 },
    );
  }
}
