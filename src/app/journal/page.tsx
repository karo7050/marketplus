"use client";

// ====== Trading Journal ======
//
// Full trade lifecycle: create, edit, close (inline), delete (confirmed).
// P&L is NET of fees + funding; R-multiple uses the stop level.
// Storage is per-user localStorage with an optional RLS-enforced Supabase
// sync (status chip is always honest about what actually happened).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { BookOpen, Download, RefreshCcw, Trash2, Pencil, LockKeyhole, EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/components/auth/auth-provider";
import { api } from "@/lib/api";
import { formatPrice, formatPercent, baseSymbol } from "@/lib/format";
import {
  addJournalEntry,
  closeJournalEntry,
  getJournal,
  importJournalEntries,
  removeJournalEntry,
  syncJournal,
  updateJournalEntry,
  computePnl,
  type JournalEntry,
  type JournalSyncStatus,
} from "@/lib/journal";

type StatusFilter = "all" | "open" | "closed";
type SideFilter = "all" | "LONG" | "SHORT";

interface FormState {
  symbol: string;
  direction: "LONG" | "SHORT";
  entry: string;
  exit: string;
  stop: string;
  margin: string;
  leverage: string;
  fees: string;
  funding: string;
  notes: string;
}

const EMPTY_FORM: FormState = {
  symbol: "",
  direction: "LONG",
  entry: "",
  exit: "",
  stop: "",
  margin: "",
  leverage: "",
  fees: "",
  funding: "",
  notes: "",
};

/** Strict positive decimal parser — rejects "12abc", negatives, "0". */
function posNum(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function toForm(e: JournalEntry): FormState {
  return {
    symbol: e.symbol,
    direction: e.direction,
    entry: String(e.entry_price),
    exit: e.exit_price != null ? String(e.exit_price) : "",
    stop: e.stop_loss != null ? String(e.stop_loss) : "",
    margin: e.size_usd != null ? String(e.size_usd) : "",
    leverage: e.leverage != null ? String(e.leverage) : "",
    fees: e.fees_usd != null && e.fees_usd > 0 ? String(e.fees_usd) : "",
    funding:
      e.funding_fees_usd != null && e.funding_fees_usd > 0
        ? String(e.funding_fees_usd)
        : "",
    notes: e.notes ?? "",
  };
}

const SYNC_LABEL: Record<JournalSyncStatus, string> = {
  anon: "Local only — sign in to sync",
  synced: "Synced with Supabase",
  unapplied: "Local only — sync table not applied (migration 0003)",
  error: "Sync failed — will retry on next change",
};

export default function JournalPage() {
  const { status: authStatus, me } = useAuth();
  const userId = me?.user.id ?? "anon";

  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<JournalSyncStatus>("anon");
  const [syncing, setSyncing] = useState(false);
  const [markPrices, setMarkPrices] = useState<Record<string, number>>({});
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [closePrice, setClosePrice] = useState("");
  // Filters
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [sideFilter, setSideFilter] = useState<SideFilter>("all");
  const [symbolFilter, setSymbolFilter] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  // ---- load (local) + sync (when signed in) ----
  useEffect(() => {
    if (loadedFor === userId) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const local = getJournal(userId);
        if (cancelled) return;
        setEntries(local);
        setLoadedFor(userId);
        if (userId !== "anon") {
          setSyncing(true);
          const res = await syncJournal(userId, local);
          if (cancelled) return;
          setSyncStatus(res.status);
          setEntries(getJournal(userId)); // pull may have merged remote rows
        } else {
          setSyncStatus("anon");
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(
            err instanceof Error ? err.message : "Failed to load the journal",
          );
        }
      } finally {
        if (!cancelled) setSyncing(false);
      }
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [userId, loadedFor]);

  const refreshAfterMutation = useCallback(
    async (nextStatus?: JournalSyncStatus) => {
      setEntries(getJournal(userId));
      if (userId !== "anon") {
        setSyncing(true);
        const res = await syncJournal(userId, getJournal(userId));
        setSyncing(false);
        setSyncStatus(nextStatus ?? res.status);
        setEntries(getJournal(userId));
      }
    },
    [userId],
  );

  // ---- mark-to-market prices (real, from the coins endpoint) ----
  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        const d = await api.coins();
        const map: Record<string, number> = {};
        for (const c of d.coins) {
          const base = baseSymbol(c.symbol);
          if (c.price != null && Number.isFinite(c.price)) map[base] = c.price;
        }
        setMarkPrices(map);
      } catch {
        /* prices stay empty — unrealized P&L honestly shows "—" */
      }
    }, 0);
    return () => clearTimeout(t);
  }, []);

  // ---- live form preview (net P&L + R) ----
  const preview = useMemo(() => {
    const entry = posNum(form.entry);
    const exit = posNum(form.exit);
    if (!entry || !exit) return null;
    return computePnl({
      direction: form.direction,
      entry_price: entry,
      exit_price: exit,
      stop_loss: posNum(form.stop),
      size_usd: posNum(form.margin),
      leverage: posNum(form.leverage),
      fees_usd: posNum(form.fees),
      funding_fees_usd: posNum(form.funding),
    });
  }, [form]);

  const submit = async () => {
    setFormError(null);
    setNotice(null);
    const symbol = form.symbol.trim().toUpperCase();
    if (!/^[A-Z0-9]{1,15}$/.test(symbol)) {
      setFormError("Enter a valid base symbol (e.g. BTC, ETH, SOL).");
      return;
    }
    const entry = posNum(form.entry);
    if (entry == null) {
      setFormError("Entry price must be a positive number.");
      return;
    }
    const exit = form.exit.trim() ? posNum(form.exit) : null;
    if (form.exit.trim() && exit == null) {
      setFormError("Exit price must be a positive number (leave empty for an open trade).");
      return;
    }
    const stop = form.stop.trim() ? posNum(form.stop) : null;
    if (form.stop.trim() && stop == null) {
      setFormError("Stop loss must be a positive number.");
      return;
    }
    if (stop != null && stop === entry) {
      setFormError("Stop loss cannot equal the entry price.");
      return;
    }
    const margin = form.margin.trim() ? posNum(form.margin) : null;
    if (form.margin.trim() && margin == null) {
      setFormError("Margin must be a positive number (USD).");
      return;
    }
    const leverage = form.leverage.trim() ? posNum(form.leverage) : null;
    if (form.leverage.trim() && (leverage == null || leverage > 200)) {
      setFormError("Leverage must be between 1 and 200.");
      return;
    }
    const fees = form.fees.trim() ? posNum(form.fees) : null;
    const funding = form.funding.trim() ? posNum(form.funding) : null;

    const payload = {
      symbol,
      direction: form.direction,
      entry_price: entry,
      exit_price: exit,
      stop_loss: stop,
      size_usd: margin,
      leverage,
      fees_usd: fees,
      funding_fees_usd: funding,
      notes: form.notes.trim() || null,
    };

    try {
      if (editingId) {
        const updated = updateJournalEntry(userId, editingId, payload);
        if (!updated) {
          setFormError("Trade not found — it may have been deleted.");
          return;
        }
        setNotice(`Trade ${symbol} updated.`);
      } else {
        addJournalEntry(userId, payload);
        setNotice(
          exit
            ? `Trade ${symbol} saved and closed (net P&L recorded).`
            : `Trade ${symbol} saved as an open position.`,
        );
      }
      setForm(EMPTY_FORM);
      setEditingId(null);
      await refreshAfterMutation();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save the trade.");
    }
  };

  const startEdit = (e: JournalEntry) => {
    setEditingId(e.id);
    setForm(toForm(e));
    setFormError(null);
    setNotice(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const confirmClose = async () => {
    if (!closingId) return;
    const price = posNum(closePrice);
    if (price == null) {
      setFormError("Close price must be a positive number.");
      return;
    }
    setBusyId(closingId);
    setFormError(null);
    try {
      const r = closeJournalEntry(userId, closingId, price);
      setClosingId(null);
      setClosePrice("");
      setNotice(
        r ? `Position closed at ${formatPrice(price)} — P&L recomputed (net).` : "Trade not found.",
      );
      await refreshAfterMutation();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to close the trade.");
    } finally {
      setBusyId(null);
    }
  };

  const removeTrade = async (e: JournalEntry) => {
    if (!window.confirm(`Delete the ${e.symbol} ${e.direction} trade? This cannot be undone.`)) {
      return;
    }
    setBusyId(e.id);
    try {
      removeJournalEntry(userId, e.id);
      if (editingId === e.id) {
        setEditingId(null);
        setForm(EMPTY_FORM);
      }
      setNotice(`Trade ${e.symbol} deleted.`);
      await refreshAfterMutation();
    } finally {
      setBusyId(null);
    }
  };

  const syncNow = async () => {
    if (userId === "anon") return;
    setSyncing(true);
    const res = await syncJournal(userId, getJournal(userId));
    setSyncing(false);
    setSyncStatus(res.status);
    setEntries(getJournal(userId));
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
      const items = Array.isArray(data) ? data : [data];
      const report = importJournalEntries(userId, items);
      setNotice(
        `Import: ${report.added} added, ${report.skippedDuplicates} duplicates skipped, ${report.skippedInvalid} invalid skipped.`,
      );
      await refreshAfterMutation();
    } catch {
      setFormError("Could not read that file — is it a journal JSON export?");
    }
  };

  // ---- derived lists & stats ----
  const filtered = useMemo(() => {
    let list = entries;
    if (statusFilter !== "all") {
      list = list.filter((e) =>
        statusFilter === "open"
          ? e.exit_price == null
          : e.exit_price != null,
      );
    }
    if (sideFilter !== "all") list = list.filter((e) => e.direction === sideFilter);
    const q = symbolFilter.trim().toUpperCase();
    if (q) list = list.filter((e) => e.symbol.includes(q));
    if (dateFrom) list = list.filter((e) => e.created_at >= dateFrom);
    if (dateTo) list = list.filter((e) => e.created_at <= `${dateTo}T23:59:59.999Z`);
    return list;
  }, [entries, statusFilter, sideFilter, symbolFilter, dateFrom, dateTo]);

  const stats = useMemo(() => {
    const closed = entries.filter((e) => e.exit_price != null && e.pnl_usd != null);
    const open = entries.filter((e) => e.exit_price == null);
    const wins = closed.filter((e) => (e.pnl_usd ?? 0) > 0);
    const losses = closed.filter((e) => (e.pnl_usd ?? 0) < 0);
    const breakeven = closed.filter((e) => (e.pnl_usd ?? 0) === 0);
    const net = closed.reduce((s, e) => s + (e.pnl_usd ?? 0), 0);
    const grossWin = wins.reduce((s, e) => s + (e.pnl_usd ?? 0), 0);
    const grossLoss = Math.abs(losses.reduce((s, e) => s + (e.pnl_usd ?? 0), 0));
    const decided = wins.length + losses.length;
    const rTrades = closed.filter((e) => e.r_multiple != null);
    const avgR =
      rTrades.length > 0
        ? rTrades.reduce((s, e) => s + (e.r_multiple ?? 0), 0) / rTrades.length
        : null;
    return {
      closedCount: closed.length,
      openCount: open.length,
      wins: wins.length,
      losses: losses.length,
      breakeven: breakeven.length,
      winRate: decided > 0 ? (wins.length / decided) * 100 : null,
      net,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : null,
      avgR,
      expectancy: closed.length > 0 ? net / closed.length : null,
    };
  }, [entries]);

  if (authStatus === "loading") {
    return (
      <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-4 py-6 sm:px-6 sm:py-8">
      {/* Heading */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
            <BookOpen className="size-5 text-primary" aria-hidden="true" />
            Trading Journal
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Net P&L (fees + funding deducted), R-multiples and per-account
            storage. Open positions are marked to the live market price.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant="outline"
            className={cn(
              "gap-1.5",
              syncStatus === "synced" && "border-long/40 text-long",
              syncStatus === "error" && "border-short/40 text-short",
            )}
            title={
              syncStatus === "unapplied"
                ? "Apply migration 0003 (trading_journal) in Supabase to enable sync."
                : undefined
            }
          >
            {syncStatus === "synced" ? (
              <RefreshCcw className="size-3" aria-hidden="true" />
            ) : syncStatus === "anon" ? (
              <EyeOff className="size-3" aria-hidden="true" />
            ) : (
              <LockKeyhole className="size-3" aria-hidden="true" />
            )}
            {SYNC_LABEL[syncStatus]}
          </Badge>
          {userId !== "anon" && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void syncNow()}
              disabled={syncing}
            >
              <RefreshCcw
                className={cn("size-3.5", syncing && "animate-spin")}
                aria-hidden="true"
              />
              Sync now
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={exportJson} disabled={entries.length === 0}>
            <Download className="size-3.5" aria-hidden="true" />
            Export
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => fileRef.current?.click()}
          >
            Import
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void importJson(f);
              e.target.value = "";
            }}
          />
        </div>
      </div>

      {(notice || formError || loadError) && (
        <p
          role={formError || loadError ? "alert" : "status"}
          className={cn(
            "rounded-md border px-3 py-2 text-sm",
            formError || loadError
              ? "border-short/30 bg-short/10 text-short"
              : "border-long/30 bg-long/10 text-long",
          )}
        >
          {formError || loadError || notice}
        </p>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard label="Open positions" value={String(stats.openCount)} />
        <StatCard
          label="Closed trades"
          value={String(stats.closedCount)}
          hint={
            stats.breakeven > 0 ? `${stats.breakeven} breakeven excluded from win rate` : undefined
          }
        />
        <StatCard
          label="Win rate"
          value={stats.winRate != null ? `${stats.winRate.toFixed(1)}%` : "—"}
          hint={`${stats.wins}W / ${stats.losses}L`}
        />
        <StatCard
          label="Net P&L"
          value={`$${formatPrice(stats.net)}`}
          valueClass={stats.net > 0 ? "text-long" : stats.net < 0 ? "text-short" : undefined}
        />
        <StatCard
          label="Profit factor"
          value={
            stats.profitFactor != null
              ? stats.profitFactor === Infinity
                ? "∞"
                : stats.profitFactor.toFixed(2)
              : "—"
          }
        />
        <StatCard
          label="Avg R / Expectancy"
          value={
            stats.avgR != null
              ? `${stats.avgR >= 0 ? "+" : ""}${stats.avgR.toFixed(2)}R`
              : "—"
          }
          hint={stats.expectancy != null ? `$${formatPrice(stats.expectancy)}/trade` : undefined}
        />
      </div>

      {/* Trade form */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">
            {editingId ? "Edit trade" : "New trade"}
            {editingId && (
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                (P&L is recomputed on save)
              </span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <Label htmlFor="j-symbol">Symbol</Label>
              <Input
                id="j-symbol"
                value={form.symbol}
                onChange={(e) => setForm({ ...form, symbol: e.target.value.toUpperCase() })}
                placeholder="BTC"
                className="h-9"
              />
            </div>
            <div className="space-y-1">
              <Label>Side</Label>
              <div className="flex items-center gap-1 rounded-md border border-border bg-background p-0.5">
                {(["LONG", "SHORT"] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setForm({ ...form, direction: d })}
                    aria-pressed={form.direction === d}
                    className={cn(
                      "flex-1 rounded px-2 py-1.5 text-xs font-medium transition-colors",
                      form.direction === d
                        ? d === "LONG"
                          ? "bg-long/20 text-long"
                          : "bg-short/20 text-short"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {d}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="j-entry">Entry price</Label>
              <Input
                id="j-entry"
                inputMode="decimal"
                value={form.entry}
                onChange={(e) => setForm({ ...form, entry: e.target.value })}
                placeholder="3000"
                className="h-9"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="j-exit">
                Exit price <span className="text-muted-foreground">(empty = open)</span>
              </Label>
              <Input
                id="j-exit"
                inputMode="decimal"
                value={form.exit}
                onChange={(e) => setForm({ ...form, exit: e.target.value })}
                placeholder="3300"
                className="h-9"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="j-stop">Stop loss (optional)</Label>
              <Input
                id="j-stop"
                inputMode="decimal"
                value={form.stop}
                onChange={(e) => setForm({ ...form, stop: e.target.value })}
                placeholder="2900"
                className="h-9"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="j-margin">Margin $ (notional = × leverage)</Label>
              <Input
                id="j-margin"
                inputMode="decimal"
                value={form.margin}
                onChange={(e) => setForm({ ...form, margin: e.target.value })}
                placeholder="500"
                className="h-9"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="j-lev">Leverage (optional, ×)</Label>
              <Input
                id="j-lev"
                inputMode="decimal"
                value={form.leverage}
                onChange={(e) => setForm({ ...form, leverage: e.target.value })}
                placeholder="2"
                className="h-9"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="j-fees">Fees $</Label>
                <Input
                  id="j-fees"
                  inputMode="decimal"
                  value={form.fees}
                  onChange={(e) => setForm({ ...form, fees: e.target.value })}
                  placeholder="1.05"
                  className="h-9"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="j-funding">Funding $</Label>
                <Input
                  id="j-funding"
                  inputMode="decimal"
                  value={form.funding}
                  onChange={(e) => setForm({ ...form, funding: e.target.value })}
                  placeholder="0.30"
                  className="h-9"
                />
              </div>
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="j-notes">Notes</Label>
            <Input
              id="j-notes"
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="Setup, reason for entry…"
              className="h-9"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              {preview ? (
                <>
                  Preview (net):{" "}
                  <span className={preview.pnl_usd != null && preview.pnl_usd >= 0 ? "text-long font-semibold" : "text-short font-semibold"}>
                    {preview.pnl_usd != null
                      ? `$${formatPrice(preview.pnl_usd)}`
                      : "—"}
                  </span>
                  {preview.roe_pct != null && (
                    <span className="ml-2">ROE {formatPercent(preview.roe_pct)}</span>
                  )}
                  {preview.r_multiple != null && (
                    <span className="ml-2">
                      R {preview.r_multiple >= 0 ? "+" : ""}
                      {preview.r_multiple.toFixed(2)}
                    </span>
                  )}
                  {preview.pnl_usd == null && (
                    <span className="ml-1">(fill margin for $ P&L)</span>
                  )}
                </>
              ) : (
                "Fill entry and exit to preview the net P&L."
              )}
            </p>
            <div className="flex items-center gap-2">
              {editingId && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setEditingId(null);
                    setForm(EMPTY_FORM);
                    setFormError(null);
                  }}
                >
                  Cancel edit
                </Button>
              )}
              <Button type="button" onClick={() => void submit()} className="h-9">
                {editingId ? "Save changes" : "Add trade"}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
          aria-label="Filter by status"
          className="h-9 rounded-md border border-border bg-background px-2 text-sm"
        >
          <option value="all">All trades</option>
          <option value="open">Open only</option>
          <option value="closed">Closed only</option>
        </select>
        <select
          value={sideFilter}
          onChange={(e) => setSideFilter(e.target.value as SideFilter)}
          aria-label="Filter by side"
          className="h-9 rounded-md border border-border bg-background px-2 text-sm"
        >
          <option value="all">Both sides</option>
          <option value="LONG">LONG only</option>
          <option value="SHORT">SHORT only</option>
        </select>
        <Input
          value={symbolFilter}
          onChange={(e) => setSymbolFilter(e.target.value.toUpperCase())}
          placeholder="Symbol…"
          aria-label="Filter by symbol"
          className="h-9 w-28"
        />
        <Input
          type="date"
          value={dateFrom}
          onChange={(e) => setDateFrom(e.target.value)}
          aria-label="From date"
          className="h-9 w-36"
        />
        <Input
          type="date"
          value={dateTo}
          onChange={(e) => setDateTo(e.target.value)}
          aria-label="To date"
          className="h-9 w-36"
        />
        <span className="text-xs text-muted-foreground">
          {filtered.length} of {entries.length} trades
        </span>
      </div>

      {/* History */}
      {filtered.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center">
            <BookOpen className="mx-auto size-6 text-muted-foreground" aria-hidden="true" />
            <p className="mt-2 text-sm font-medium">
              {entries.length === 0 ? "Journal is empty" : "No trades match the filters"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {entries.length === 0
                ? "Add your first trade with the form above. Records are stored per account in this browser."
                : "Try clearing the filters below."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2">Symbol</th>
                  <th className="px-3 py-2">Side</th>
                  <th className="px-3 py-2 text-right">Entry</th>
                  <th className="px-3 py-2 text-right">Exit / Mark</th>
                  <th className="px-3 py-2 text-right">Margin × Lev</th>
                  <th className="px-3 py-2 text-right">Net P&L</th>
                  <th className="px-3 py-2 text-right">ROE</th>
                  <th className="px-3 py-2 text-right">R</th>
                  <th className="px-3 py-2">Opened</th>
                  <th className="px-3 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((e) => {
                  const isOpen = e.exit_price == null;
                  const mark = markPrices[e.symbol];
                  const lev = e.leverage && e.leverage > 0 ? e.leverage : 1;
                  const unrealized =
                    isOpen && e.size_usd && mark
                      ? (e.direction === "LONG" ? 1 : -1) *
                        ((mark - e.entry_price) / e.entry_price) *
                        e.size_usd *
                        lev
                      : null;
                  const roe =
                    !isOpen && e.size_usd
                      ? computePnl({
                          direction: e.direction,
                          entry_price: e.entry_price,
                          exit_price: e.exit_price!,
                          size_usd: e.size_usd,
                          leverage: e.leverage,
                          fees_usd: e.fees_usd,
                          funding_fees_usd: e.funding_fees_usd,
                        }).roe_pct
                      : null;
                  return (
                    <tr
                      key={e.id}
                      className="border-b border-border/60 last:border-0 hover:bg-muted/30"
                    >
                      <td className="px-3 py-2 font-medium">
                        <Link href={`/coin/${e.symbol}`} className="hover:text-primary hover:underline">
                          {e.symbol}
                        </Link>
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={cn(
                            "text-xs font-semibold",
                            e.direction === "LONG" ? "text-long" : "text-short",
                          )}
                        >
                          {e.direction}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {formatPrice(e.entry_price)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {isOpen ? (
                          mark ? (
                            <span title="Live market price (mark-to-market)">
                              {formatPrice(mark)}
                              <span className="ml-1 text-[10px] text-muted-foreground">live</span>
                            </span>
                          ) : (
                            <span className="text-muted-foreground">open</span>
                          )
                        ) : (
                          formatPrice(e.exit_price!)
                        )}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {e.size_usd ? (
                          <>
                            ${formatPrice(e.size_usd)}
                            <span className="text-muted-foreground"> × {lev}</span>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td
                        className={cn(
                          "px-3 py-2 text-right font-mono tabular-nums font-semibold",
                          (isOpen ? unrealized : e.pnl_usd) == null && "text-muted-foreground",
                          (isOpen ? unrealized ?? 0 : e.pnl_usd ?? 0) > 0 && "text-long",
                          (isOpen ? unrealized ?? 0 : e.pnl_usd ?? 0) < 0 && "text-short",
                        )}
                      >
                        {isOpen
                          ? unrealized != null
                            ? `$${formatPrice(unrealized)}`
                            : "—"
                          : e.pnl_usd != null
                            ? `$${formatPrice(e.pnl_usd)}`
                            : "—"}
                        {isOpen && unrealized != null && (
                          <span className="ml-1 text-[10px] text-muted-foreground">est.</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {roe != null ? formatPercent(roe) : "—"}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {e.r_multiple != null ? (
                          <span
                            className={e.r_multiple >= 0 ? "text-long" : "text-short"}
                          >
                            {e.r_multiple >= 0 ? "+" : ""}
                            {e.r_multiple.toFixed(2)}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs text-muted-foreground">
                        {new Date(e.created_at).toLocaleDateString("en-US", {
                          month: "short",
                          day: "numeric",
                        })}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center justify-end gap-1">
                          {isOpen && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              onClick={() => {
                                setClosingId(closingId === e.id ? null : e.id);
                                setClosePrice(mark ? String(mark) : "");
                                setFormError(null);
                              }}
                              disabled={busyId === e.id}
                              title="Close this position at a price"
                            >
                              Close
                            </Button>
                          )}
                          <button
                            type="button"
                            onClick={() => startEdit(e)}
                            aria-label={`Edit ${e.symbol} trade`}
                            title="Edit"
                            className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                          >
                            <Pencil className="size-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void removeTrade(e)}
                            aria-label={`Delete ${e.symbol} trade`}
                            title="Delete (asks for confirmation)"
                            className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-short"
                            disabled={busyId === e.id}
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          </button>
                        </div>
                        {closingId === e.id && (
                          <div className="mt-2 flex items-center justify-end gap-2">
                            <Input
                              inputMode="decimal"
                              value={closePrice}
                              onChange={(ev) => setClosePrice(ev.target.value)}
                              placeholder="Exit price"
                              aria-label="Exit price for closing"
                              className="h-8 w-32"
                            />
                            <Button
                              size="sm"
                              className="h-8 px-2 text-xs"
                              onClick={() => void confirmClose()}
                              disabled={busyId === e.id}
                            >
                              Confirm
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-8 px-2 text-xs"
                              onClick={() => setClosingId(null)}
                            >
                              Cancel
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      <p className="text-center text-xs text-muted-foreground">
        Records are stored per account in this browser (and synced to Supabase
        when the sync table is applied). Export creates a JSON backup with
        original timestamps.
      </p>
    </div>
  );
}

function StatCard({
  label,
  value,
  valueClass,
  hint,
}: {
  label: string;
  value: string;
  valueClass?: string;
  hint?: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2.5">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn("mt-0.5 font-mono text-lg font-semibold tabular-nums", valueClass)}>
        {value}
      </p>
      {hint && <p className="text-[10px] text-muted-foreground">{hint}</p>}
    </div>
  );
}
