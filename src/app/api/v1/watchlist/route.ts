import { jsonCors, optionsCors } from "@/lib/cors";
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
  try {
    const body = (await request.json()) as Partial<WatchlistInput>;
    if (!body?.symbol) {
      return jsonCors({ error: "symbol is required" }, { status: 400 });
    }
    const result = await addWatchlist({
      symbol: String(body.symbol),
      direction: body.direction ? String(body.direction) : undefined,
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
  try {
    const url = new URL(request.url);
    const id = parseInt(url.searchParams.get("id") || "", 10);
    if (!Number.isFinite(id)) {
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
