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

    // ?limit= clamped to 1..500 (was previously unclamped).
    const parsed = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
    const limit = Number.isNaN(parsed) ? 20 : Math.min(500, Math.max(1, parsed));

    // ?status=ACTIVE|SETTLED|EXPIRED|ALL (default ALL = historic behavior).
    const statusRaw = (url.searchParams.get("status") ?? "ALL").toUpperCase();
    const allowed = ["ACTIVE", "SETTLED", "EXPIRED", "ALL"] as const;
    const status = (allowed as readonly string[]).includes(statusRaw)
      ? (statusRaw as (typeof allowed)[number])
      : "ALL";

    const signals = await scannerData.signals(limit, status);
    return jsonCors({ signals, count: signals.length });
  } catch (err) {
    return jsonCors(
      { error: err instanceof Error ? err.message : "Failed to load signals" },
      { status: 500 },
    );
  }
}
