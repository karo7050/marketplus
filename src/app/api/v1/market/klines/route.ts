import { jsonCors, optionsCors } from "@/lib/cors";
import { fetchKlines } from "@/lib/scanner-data";
import { rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const VALID_INTERVALS = new Set(["15", "60", "240", "D", "W"]);

export async function OPTIONS() {
  return optionsCors();
}

/**
 * GET /api/v1/market/klines?symbol=BTC&interval=60&limit=200
 *
 * Real OHLCV candles for the interactive chart (Bybit -> OKX -> Binance
 * mirror chain, 60s isolate cache upstream). No synthetic candles are ever
 * generated — when all providers fail the route honestly reports
 * unavailability. Rate limited per IP (the mini-chart feature fans out
 * per-symbol requests, so this guards the upstream providers).
 */
export async function GET(request: Request) {
  if (!rateLimit(request, "klines", 60, 60_000)) {
    return jsonCors(
      { error: "Rate limit exceeded — max 60 kline requests per minute" },
      { status: 429 },
    );
  }
  try {
    const url = new URL(request.url);
    const symbol = (url.searchParams.get("symbol") || "").trim();
    const interval = url.searchParams.get("interval") || "60";
    const limitRaw = parseInt(url.searchParams.get("limit") || "200", 10);
    const limit = Number.isFinite(limitRaw)
      ? Math.min(1000, Math.max(50, limitRaw))
      : 200;

    if (!symbol || !/^[A-Za-z0-9]{1,20}$/.test(symbol)) {
      return jsonCors(
        { error: "Invalid or missing 'symbol' parameter" },
        { status: 400 },
      );
    }
    if (!VALID_INTERVALS.has(interval)) {
      return jsonCors(
        { error: "Invalid 'interval' — use 15 | 60 | 240 | D | W" },
        { status: 400 },
      );
    }

    const result = await fetchKlines(
      symbol.toUpperCase(),
      interval as "15" | "60" | "240" | "D" | "W",
      limit,
    );

    if (!result || result.candles.length === 0) {
      return jsonCors(
        {
          symbol: symbol.toUpperCase(),
          interval,
          source: null,
          candles: [],
          count: 0,
          error: `No kline data available for ${symbol.toUpperCase()} (${interval})`,
        },
        { status: 404 },
      );
    }

    return jsonCors({
      symbol: symbol.toUpperCase(),
      interval,
      source: result.source,
      candles: result.candles,
      count: result.candles.length,
    });
  } catch (err) {
    return jsonCors(
      {
        error:
          err instanceof Error ? err.message : "Failed to load kline data",
      },
      { status: 500 },
    );
  }
}
