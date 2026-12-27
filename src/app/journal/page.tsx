"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NotebookPen,
  RefreshCw,
  Plus,
  Trash2,
  Download,
  Upload,
  TrendingUp,
  TrendingDown,
  HardDrive,
  CircleAlert,
} from "lucide-react";
import { formatPrice, formatPercent, baseSymbol, timeAgo } from "@/lib/format";
import { ErrorState, EmptyState } from "@/components/common/states";
import { getJournal, addJournalEntry, removeJournalEntry, type JournalEntry } from "@/lib/journal";

function StatPill({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "default" | "long" | "short";
}) {
  const toneText =
    tone === "long" ? "text-long" : tone === "short" ? "text-short" : "text-foreground";
  return (
    <div className="rounded-lg border border-border bg-card px-4 py-3">
      <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn("mt-1 font-mono text-lg font-semibold tabular-nums", toneText)}>
        {value}
      </p>
    </div>
  );
}

export default function JournalPage() {
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Form state
  const [symbol, setSymbol] = useState("");
  const [direction, setDirection] = useState<"LONG" | "SHORT">("LONG");
  const [entry, setEntry] = useState("");
  const [exit, setExit] = useState("");
  const [size, setSize] = useState("");
  const [leverage, setLeverage] = useState("");
  const [notes, setNotes] = useState("");

  const load = useCallback(() => {
    try {
      setEntries(getJournal());
      setError(null);
    } catch {
      setError("Failed to read journal from browser storage");
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    // Defer storage access out of the effect body (hydration-safe).
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  const resetForm = () => {
    setSymbol("");
    setEntry("");
    setExit("");
    setSize("");
    setLeverage("");
    setNotes("");
    setDirection("LONG");
  };

  const save = async () => {
    if (saving) return;
    setFormError(null);
    const entryP = parseFloat(entry);
    if (!symbol.trim() || !Number.isFinite(entryP) || entryP <= 0) {
      setFormError("Symbol and a valid entry price are required");
      return;
    }
    const exitP = exit ? parseFloat(exit) : null;
    if (exit != null && !Number.isFinite(exitP as number)) {
      setFormError("Exit price must be a number");
      return;
    }
    setSaving(true);
    try {
      addJournalEntry({
        symbol: symbol.trim().toUpperCase(),
        direction,
        entry_price: entryP,
        exit_price: exitP,
        size_usd: size ? parseFloat(size) : null,
        leverage: leverage ? parseFloat(leverage) : null,
        notes: notes.trim() || null,
      });
      resetForm();
      load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(entries, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `marketplus-journal-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importJson = async (file: File) => {
    try {
      const text = await file.text();
      const data = JSON.parse(text) as unknown;
      if (!Array.isArray(data)) throw new Error("Invalid journal file");
      for (const item of data as JournalEntry[]) {
        if (item?.symbol && typeof item.entry_price === "number") {
          addJournalEntry({
            symbol: item.symbol,
            direction: item.direction === "SHORT" ? "SHORT" : "LONG",
            entry_price: item.entry_price,
            exit_price: item.exit_price ?? null,
            size_usd: item.size_usd ?? null,
            leverage: item.leverage ?? null,
            notes: item.notes ?? null,
          });
        }
      }
      load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Import failed");
    }
  };

  // Honest performance stats computed from closed trades only.
  const stats = useMemo(() => {
    const closed = entries.filter((e) => e.exit_price != null && e.pnl_usd != null);
    const wins = closed.filter((e) => (e.pnl_usd ?? 0) > 0).length;
    const losses = closed.filter((e) => (e.pnl_usd ?? 0) <= 0).length;
    const pnl = closed.reduce((s, e) => s + (e.pnl_usd ?? 0), 0);
    const winRate = closed.length > 0 ? (wins / closed.length) * 100 : null;
    return { closed, open: entries.length - closed.length, wins, losses, pnl, winRate };
  }, [entries]);

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 sm:py-8">
      {/* Heading */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
            <NotebookPen className="size-5 text-primary" aria-hidden="true" />
            Trading Journal
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Log your manual trades with entry/exit and P&L.{" "}
            <span className="inline-flex items-center gap-1">
              <HardDrive className="size-3" aria-hidden="true" />
              Stored locally in this browser — export JSON to back up or move.
            </span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={exportJson} disabled={entries.length === 0}>
            <Download className="size-3.5" aria-hidden="true" />
            Export
          </Button>
          <label className="inline-flex">
            <input
              type="file"
              accept="application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importJson(f);
                e.target.value = "";
              }}
            />
            <span className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-input bg-background px-3 text-xs font-medium hover:bg-accent">
              <Upload className="size-3.5" aria-hidden="true" />
              Import
            </span>
          </label>
          <Button variant="outline" size="sm" onClick={load}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {/* Stats */}
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
        <StatPill label="Trades" value={String(entries.length)} tone="default" />
        <StatPill label="Closed" value={String(stats.closed.length)} tone="default" />
        <StatPill label="Win Rate" value={stats.winRate != null ? formatPercent(stats.winRate) : "—"} tone="default" />
        <StatPill label="Wins / Losses" value={`${stats.wins}/${stats.losses}`} tone="default" />
        <StatPill
          label="Net P&L"
          value={stats.closed.length > 0 ? `$${formatPrice(stats.pnl)}` : "—"}
          tone={stats.pnl > 0 ? "long" : stats.pnl < 0 ? "short" : "default"}
        />
      </div>

      {/* Add form */}
      <div className="mt-4 rounded-lg border border-border bg-card p-4">
        <p className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <Plus className="size-3.5" aria-hidden="true" />
          New entry
        </p>
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          <Input
            value={symbol}
            onChange={(e) => setSymbol(e.target.value.toUpperCase())}
            placeholder="Symbol (e.g. BTC)"
            className="h-9 w-full lg:w-32"
            aria-label="Symbol"
          />
          <div className="flex items-center gap-1 rounded-md border border-border bg-background p-0.5">
            {(["LONG", "SHORT"] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDirection(d)}
                aria-pressed={direction === d}
                className={cn(
                  "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                  direction === d
                    ? d === "LONG"
                      ? "bg-long text-long"
                      : "bg-short text-short"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {d}
              </button>
            ))}
          </div>
          <Input value={entry} onChange={(e) => setEntry(e.target.value)} placeholder="Entry *" inputMode="decimal" className="h-9 w-full lg:w-28" aria-label="Entry price" />
          <Input value={exit} onChange={(e) => setExit(e.target.value)} placeholder="Exit" inputMode="decimal" className="h-9 w-full lg:w-28" aria-label="Exit price" />
          <Input value={size} onChange={(e) => setSize(e.target.value)} placeholder="Size $" inputMode="decimal" className="h-9 w-full lg:w-24" aria-label="Position size USD" />
          <Input value={leverage} onChange={(e) => setLeverage(e.target.value)} placeholder="Leverage" inputMode="decimal" className="h-9 w-full lg:w-24" aria-label="Leverage" />
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes…" className="h-9 w-full lg:flex-1" aria-label="Notes" />
          <Button size="sm" onClick={save} disabled={saving || !symbol.trim()}>
            <Plus className="size-3.5" aria-hidden="true" />
            Save
          </Button>
        </div>
        {formError && (
          <p className="mt-2 flex items-center gap-1 text-xs text-short">
            <CircleAlert className="size-3.5" aria-hidden="true" />
            {formError}
          </p>
        )}
      </div>

      {/* Entries */}
      <div className="mt-5">
        {!loaded ? (
          <div className="space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-16" />
            ))}
          </div>
        ) : error ? (
          <ErrorState message={error} onRetry={load} className="py-8" />
        ) : entries.length === 0 ? (
          <EmptyState
            title="No journal entries"
            message="Log your first trade above — entry price is the only required field."
            className="py-10"
            icon={<NotebookPen className="size-6" />}
          />
        ) : (
          <div className="overflow-hidden rounded-lg border border-border">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="px-3 py-2 font-medium">Coin</th>
                    <th className="px-3 py-2 font-medium">Dir</th>
                    <th className="px-3 py-2 font-medium">Entry</th>
                    <th className="px-3 py-2 font-medium">Exit</th>
                    <th className="px-3 py-2 font-medium">Size</th>
                    <th className="px-3 py-2 font-medium">Lev</th>
                    <th className="px-3 py-2 font-medium">Return</th>
                    <th className="px-3 py-2 font-medium">P&L</th>
                    <th className="px-3 py-2 font-medium">Added</th>
                    <th className="px-3 py-2 font-medium">Notes</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {entries.map((e) => {
                    const ret =
                      e.exit_price != null
                        ? ((e.direction === "SHORT" ? -1 : 1) *
                            ((e.exit_price - e.entry_price) / e.entry_price)) *
                          100
                        : null;
                    const pnl = e.pnl_usd;
                    return (
                      <tr key={e.id} className="border-b border-border/60 last:border-0">
                        <td className="px-3 py-2 font-medium">{baseSymbol(e.symbol)}</td>
                        <td className="px-3 py-2">
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 text-xs font-semibold",
                              e.direction === "LONG" ? "text-long" : "text-short",
                            )}
                          >
                            {e.direction === "LONG" ? (
                              <TrendingUp className="size-3" aria-hidden="true" />
                            ) : (
                              <TrendingDown className="size-3" aria-hidden="true" />
                            )}
                            {e.direction}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums">{formatPrice(e.entry_price)}</td>
                        <td className="px-3 py-2 font-mono tabular-nums">
                          {e.exit_price != null ? formatPrice(e.exit_price) : <span className="text-muted-foreground">open</span>}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums">{e.size_usd != null ? `$${formatPrice(e.size_usd)}` : "—"}</td>
                        <td className="px-3 py-2 font-mono tabular-nums">{e.leverage != null ? `${e.leverage}x` : "—"}</td>
                        <td className={cn("px-3 py-2 font-mono tabular-nums", ret != null ? (ret >= 0 ? "text-long" : "text-short") : "text-muted-foreground")}>
                          {ret != null ? formatPercent(ret) : "—"}
                        </td>
                        <td className={cn("px-3 py-2 font-mono tabular-nums", pnl != null ? (pnl >= 0 ? "text-long" : "text-short") : "text-muted-foreground")}>
                          {pnl != null ? `$${formatPrice(pnl)}` : "—"}
                        </td>
                        <td className="px-3 py-2 text-xs text-muted-foreground">{timeAgo(e.created_at)}</td>
                        <td className="max-w-48 truncate px-3 py-2 text-xs text-muted-foreground" title={e.notes ?? undefined}>
                          {e.notes || "—"}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-7 text-muted-foreground hover:text-short"
                            onClick={() => {
                              removeJournalEntry(e.id);
                              load();
                            }}
                            aria-label="Delete entry"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
