import { jsonCors, optionsCors } from "@/lib/cors";
import { rateLimit } from "@/lib/rate-limit";
import {
  listWatchlist,
  addWatchlist,
  removeWatchlist,
  type WatchlistInput,
} from "@/lib/platform-data";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function OPTIONS() {
  return optionsCors();
}

export async function GET() {
  try {
    const data = await listWatchlist();
    return jsonCors(data);
  } catch (err) {
    return jsonCors(
      { error: err instanceof Error ? err.message : "Failed to load watchlist" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  // Public write endpoint — throttle abusive bursts (10 adds per minute/IP).
  if (!rateLimit(request, "watchlist-post", 10, 60_000)) {
    return jsonCors(
      { ok: false, error: "Too many requests — slow down" },
      { status: 429 },
    );
  }
  try {
    let body: Partial<WatchlistInput>;
    try {
      body = (await request.json()) as Partial<WatchlistInput>;
    } catch {
      // Malformed JSON is a client error, not a server fault.
      return jsonCors({ error: "Invalid JSON body" }, { status: 400 });
    }
    if (!body?.symbol || typeof body.symbol !== "string") {
      return jsonCors({ error: "symbol is required" }, { status: 400 });
    }
    const result = await addWatchlist({
      symbol: String(body.symbol),
      direction: typeof body.direction === "string" ? body.direction : undefined,
      entry_price:
        typeof body.entry_price === "number" ? body.entry_price : null,
      stop_loss: typeof body.stop_loss === "number" ? body.stop_loss : null,
    });
    return jsonCors(result, { status: result.ok ? 200 : 400 });
  } catch (err) {
    return jsonCors(
      { error: err instanceof Error ? err.message : "Watchlist write failed" },
      { status: 500 },
    );
  }
}

export async function DELETE(request: Request) {
  if (!rateLimit(request, "watchlist-delete", 20, 60_000)) {
    return jsonCors(
      { ok: false, error: "Too many requests — slow down" },
      { status: 429 },
    );
  }
  try {
    const url = new URL(request.url);
    const id = parseInt(url.searchParams.get("id") || "", 10);
    if (!Number.isFinite(id) || id <= 0) {
      return jsonCors({ error: "id query param is required" }, { status: 400 });
    }
    const result = await removeWatchlist(id);
    return jsonCors(result, { status: result.ok ? 200 : 400 });
  } catch (err) {
    return jsonCors(
      { error: err instanceof Error ? err.message : "Watchlist delete failed" },
      { status: 500 },
    );
  }
}
