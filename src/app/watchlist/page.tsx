"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
  Bot,
  CircleAlert,
  Target,
  ShieldAlert,
} from "lucide-react";
import { api, ApiError, type WatchlistEntry } from "@/lib/api";
import { formatPrice, formatPercent, baseSymbol, timeAgo } from "@/lib/format";
import { ErrorState, EmptyState } from "@/components/common/states";

type Direction = "WATCH" | "LONG" | "SHORT";

const DIR_META: Record<Direction, { icon: typeof Eye; tone: string }> = {
  LONG: { icon: ArrowUpRight, tone: "text-long" },
  SHORT: { icon: ArrowDownRight, tone: "text-short" },
  WATCH: { icon: Minus, tone: "text-muted-foreground" },
};

export default function WatchlistPage() {
  const [entries, setEntries] = useState<WatchlistEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [symbol, setSymbol] = useState("");
  const [direction, setDirection] = useState<Direction>("WATCH");
  const [entryPrice, setEntryPrice] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    try {
      const data = await api.watchlist();
      if (id !== reqId.current) return;
      setEntries(data.entries);
      setError(null);
    } catch (err) {
      if (id !== reqId.current) return;
      setError(err instanceof ApiError ? err.message : "Failed to load watchlist");
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const refresh = () => {
    setLoading(true);
    void load();
  };

  const add = async () => {
    if (!symbol.trim() || adding) return;
    setAdding(true);
    setFormError(null);
    try {
      const res = await api.addWatch({
        symbol: symbol.trim(),
        direction,
        entry_price: entryPrice ? parseFloat(entryPrice) : null,
        stop_loss: stopLoss ? parseFloat(stopLoss) : null,
      });
      if (!res.ok) {
        setFormError(res.error || "Failed to add");
        return;
      }
      setSymbol("");
      setEntryPrice("");
      setStopLoss("");
      setDirection("WATCH");
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to add");
    } finally {
      setAdding(false);
    }
  };

  const remove = async (id: number) => {
    setBusyId(id);
    try {
      await api.removeWatch(id);
      setEntries((prev) => prev.filter((e) => e.id !== id));
    } catch {
      /* row stays — refresh will reveal the real state */
    } finally {
      setBusyId(null);
    }
  };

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
            Your tracked coins with live prices — stored in Supabase, synced across devices.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={refresh} disabled={loading}>
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} aria-hidden="true" />
          Refresh
        </Button>
      </div>

      {/* Add form */}
      <div className="mt-4 rounded-lg border border-border bg-card p-4">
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
          />
          <div className="flex items-center gap-1 rounded-md border border-border bg-background p-0.5">
            {(["WATCH", "LONG", "SHORT"] as Direction[]).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDirection(d)}
                aria-pressed={direction === d}
                className={cn(
                  "rounded px-2.5 py-1 text-xs font-medium transition-colors",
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
          <Button size="sm" onClick={add} disabled={adding || !symbol.trim()}>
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
      </div>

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
            message="Add a coin above, or add one from the Scanner table."
            className="py-10"
            icon={<Eye className="size-6" />}
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {entries.map((e) => {
              const dir = (DIR_META[e.direction as Direction] || DIR_META.WATCH);
              const DirIcon = dir.icon;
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
                      href={`/coin/${baseSymbol(e.symbol)}`}
                      className="flex items-center gap-2 text-sm font-semibold hover:text-primary"
                    >
                      <DirIcon className={cn("size-4", dir.tone)} aria-hidden="true" />
                      {baseSymbol(e.symbol)}/USDT
                    </Link>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-muted-foreground">
                        {timeAgo(e.added_at)}
                      </span>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 text-muted-foreground hover:text-short"
                        onClick={() => remove(e.id)}
                        disabled={busyId === e.id}
                        aria-label={`Remove ${baseSymbol(e.symbol)}`}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>

                  <div className="font-mono text-lg font-semibold tabular-nums">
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
    </div>
  );
}
