"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Eye,
  RefreshCw,
  Plus,
  Trash2,
  ArrowUpRight,
  ArrowDownRight,
  Minus,
  CircleAlert,
  Target,
  ShieldAlert,
  X,
} from "lucide-react";
import { api, ApiError, type WatchlistEntry } from "@/lib/api";
import { formatPrice, formatPercent, baseSymbol, timeAgo } from "@/lib/format";
import { ErrorState, EmptyState } from "@/components/common/states";
import {
  MiniCandles,
  MiniTfToggle,
  type MiniTf,
} from "@/components/market/mini-candles";

type Direction = "WATCH" | "LONG" | "SHORT";

const DIR_META: Record<Direction, { icon: typeof Eye; tone: string }> = {
  LONG: { icon: ArrowUpRight, tone: "text-long" },
  SHORT: { icon: ArrowDownRight, tone: "text-short" },
  WATCH: { icon: Minus, tone: "text-muted-foreground" },
};

type SortKey = "newest" | "symbol" | "price" | "change";

/** Strict decimal: "12.5", "0.001" — rejects "12abc", "", negatives. */
function parseStrictPositive(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export default function WatchlistPage() {
  const [entries, setEntries] = useState<WatchlistEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [symbol, setSymbol] = useState("");
  const [direction, setDirection] = useState<Direction>("WATCH");
  const [entryPrice, setEntryPrice] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const [miniTf, setMiniTf] = useState<MiniTf>("D");
  const [sortKey, setSortKey] = useState<SortKey>("newest");
  const reqId = useRef(0);

  const load = useCallback(async (silent = false) => {
    const id = ++reqId.current;
    try {
      const data = await api.watchlist();
      if (id !== reqId.current) return;
      setEntries(data.entries);
      setError(null);
    } catch (err) {
      if (id !== reqId.current) return;
      // Keep the previous list visible on a silent refresh failure —
      // only a first load turns the error into a full error state.
      if (!silent) setError(err instanceof ApiError ? err.message : "Failed to load watchlist");
    } finally {
      if (id === reqId.current && !silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  // Live prices: silent refresh every 60s (server ticker cache is 10-60s).
  useEffect(() => {
    const iv = setInterval(() => void load(true), 60_000);
    return () => clearInterval(iv);
  }, [load]);

  const refresh = () => void load(true);

  const add = async () => {
    if (!symbol.trim() || adding) return;
    const entry = entryPrice.trim() ? parseStrictPositive(entryPrice) : null;
    const stop = stopLoss.trim() ? parseStrictPositive(stopLoss) : null;
    if (entryPrice.trim() && entry == null) {
      setFormError("Entry price must be a positive number (e.g. 123.45)");
      return;
    }
    if (stopLoss.trim() && stop == null) {
      setFormError("Stop loss must be a positive number (e.g. 100.00)");
      return;
    }
    setAdding(true);
    setFormError(null);
    try {
      const res = await api.addWatch({
        symbol: symbol.trim(),
        direction,
        entry_price: entry,
        stop_loss: stop,
      });
      if (!res.ok) {
        setFormError(res.error || "Failed to add");
        return;
      }
      setSymbol("");
      setEntryPrice("");
      setStopLoss("");
      setDirection("WATCH");
      await load(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to add");
    } finally {
      setAdding(false);
    }
  };

  const remove = async (id: number, sym: string) => {
    setBusyId(id);
    setListError(null);
    try {
      const res = await api.removeWatch(id);
      if (!res.ok) {
        setListError(`${sym}: ${res.error ?? "failed to remove"}`);
        return;
      }
      setEntries((prev) => prev.filter((e) => e.id !== id));
    } catch (err) {
      // The row stays — and the user is told why instead of silence.
      setListError(
        `${sym}: ${err instanceof Error ? err.message : "failed to remove"}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  const sorted = useMemo(() => {
    const list = [...entries];
    list.sort((a, b) => {
      switch (sortKey) {
        case "symbol":
          return baseSymbol(a.symbol).localeCompare(baseSymbol(b.symbol));
        case "price":
          return (b.price ?? -1) - (a.price ?? -1);
        case "change":
          return (b.change_24h ?? -Infinity) - (a.change_24h ?? -Infinity);
        default:
          return (b.added_at ?? "").localeCompare(a.added_at ?? "");
      }
    });
    return list;
  }, [entries, sortKey]);

  const riskOf = (e: WatchlistEntry): number | null =>
    e.entry_price && e.stop_loss
      ? Math.abs((e.entry_price - e.stop_loss) / e.entry_price) * 100
      : null;

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 sm:py-8">
      {/* Heading */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
            <Eye className="size-5 text-primary" aria-hidden="true" />
            Watchlist
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Tracked coins with live prices. Personal per account when you are
            signed in (and the user-scope migration is applied); shared list
            otherwise.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <MiniTfToggle value={miniTf} onChange={setMiniTf} />
          <select
            value={sortKey}
            onChange={(e) => setSortKey(e.target.value as SortKey)}
            aria-label="Sort watchlist"
            className="h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground"
          >
            <option value="newest">Newest first</option>
            <option value="symbol">Symbol A–Z</option>
            <option value="price">Price (high → low)</option>
            <option value="change">24h % (high → low)</option>
          </select>
          <Button variant="outline" size="sm" onClick={refresh} disabled={loading}>
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {/* Add form */}
      <form
        className="mt-4 rounded-lg border border-border bg-card p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <p className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <Plus className="size-3.5" aria-hidden="true" />
          Add coin
        </p>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Input
            value={symbol}
            onChange={(e) => setSymbol(e.target.value.toUpperCase())}
            placeholder="Symbol (e.g. SOL)"
            className="h-9 w-full sm:w-40"
            aria-label="Symbol"
            required
          />
          <div className="flex items-center gap-1 rounded-md border border-border bg-background p-0.5">
            {(["WATCH", "LONG", "SHORT"] as Direction[]).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDirection(d)}
                aria-pressed={direction === d}
                className={cn(
                  "rounded px-2.5 py-1.5 text-xs font-medium transition-colors",
                  direction === d
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {d}
              </button>
            ))}
          </div>
          <Input
            value={entryPrice}
            onChange={(e) => setEntryPrice(e.target.value)}
            placeholder="Entry (optional)"
            inputMode="decimal"
            className="h-9 w-full sm:w-36"
            aria-label="Entry price"
          />
          <Input
            value={stopLoss}
            onChange={(e) => setStopLoss(e.target.value)}
            placeholder="Stop (optional)"
            inputMode="decimal"
            className="h-9 w-full sm:w-36"
            aria-label="Stop loss"
          />
          <Button type="submit" size="sm" disabled={adding || !symbol.trim()}>
            <Plus className="size-3.5" aria-hidden="true" />
            Add
          </Button>
        </div>
        {formError && (
          <p className="mt-2 flex items-center gap-1 text-xs text-short">
            <CircleAlert className="size-3.5" aria-hidden="true" />
            {formError}
          </p>
        )}
      </form>

      {/* List */}
      <div className="mt-5">
        {loading ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-32" />
            ))}
          </div>
        ) : error ? (
          <ErrorState message={error} onRetry={refresh} className="py-8" />
        ) : entries.length === 0 ? (
          <EmptyState
            title="Watchlist is empty"
            message="Add a coin above, or add one from the Scanner table (star icon)."
            className="py-10"
            icon={<Eye className="size-6" />}
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {sorted.map((e) => {
              const dir = DIR_META[e.direction as Direction] || DIR_META.WATCH;
              const DirIcon = dir.icon;
              const sym = baseSymbol(e.symbol);
              const risk = riskOf(e);
              // Distance from live price to entry (honest null without data)
              const dist =
                e.price && e.entry_price
                  ? ((e.entry_price - e.price) / e.price) * 100
                  : null;
              return (
                <div
                  key={e.id}
                  className="group flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Link
                      href={`/coin/${sym}`}
                      className="flex items-center gap-2 text-sm font-semibold hover:text-primary"
                    >
                      <DirIcon className={cn("size-4", dir.tone)} aria-hidden="true" />
                      {sym}/USDT
                    </Link>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-muted-foreground">
                        {timeAgo(e.added_at)}
                      </span>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8 text-muted-foreground hover:text-short"
                        onClick={() => void remove(e.id, sym)}
                        disabled={busyId === e.id}
                        aria-label={`Remove ${sym}`}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="w-[110px] shrink-0" aria-hidden="true">
                      <MiniCandles symbol={sym} tf={miniTf} height={30} />
                    </span>
                    <div className="min-w-0 font-mono text-lg font-semibold tabular-nums">
                      {e.price != null ? `$${formatPrice(e.price)}` : "—"}
                      {e.change_24h != null && (
                        <span
                          className={cn(
                            "ml-2 text-xs font-medium",
                            e.change_24h >= 0 ? "text-long" : "text-short",
                          )}
                        >
                          {formatPercent(e.change_24h)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    {e.entry_price != null && (
                      <span className="inline-flex items-center gap-1">
                        <Target className="size-3" aria-hidden="true" />
                        Entry {formatPrice(e.entry_price)}
                        {dist != null && (
                          <span className="text-foreground/70">
                            ({formatPercent(dist)} away)
                          </span>
                        )}
                      </span>
                    )}
                    {e.stop_loss != null && (
                      <span className="inline-flex items-center gap-1">
                        <ShieldAlert className="size-3" aria-hidden="true" />
                        Stop {formatPrice(e.stop_loss)}
                      </span>
                    )}
                    {risk != null && <span>Risk {formatPercent(risk)}</span>}
                    {e.entry_price == null && e.stop_loss == null && (
                      <span>No levels set</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Deletion / silent-refresh failure banner */}
      {listError && (
        <div className="mt-4 flex items-center justify-between gap-3 rounded-md border border-short/30 bg-short/10 px-3 py-2 text-xs text-short">
          <span className="min-w-0 flex-1">{listError}</span>
          <button
            type="button"
            onClick={() => setListError(null)}
            aria-label="Dismiss message"
            className="shrink-0 hover:opacity-70"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
