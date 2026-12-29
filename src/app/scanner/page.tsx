"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  RefreshCw,
  Search,
  Radar,
  SlidersHorizontal,
  Columns3,
  RotateCcw,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Star,
  X,
  Save,
} from "lucide-react";

import { api, ApiError } from "@/lib/api";
import type { CoinRow } from "@/types";
import {
  formatPrice,
  formatCompactUsd,
  baseSymbol,
} from "@/lib/format";
import { ErrorState, EmptyState } from "@/components/common/states";
import {
  DirectionBadge,
  ChangeText,
  RsiCell,
  ConfidenceBar,
} from "@/components/common/badges";
import {
  MiniCandles,
  MiniTfToggle,
  type MiniTf,
} from "@/components/market/mini-candles";

// ====== Filter model ====== //

type FilterKey =
  | "all"
  | "long"
  | "short"
  | "strong-vs-btc"
  | "high-volume"
  | "high-rvol"
  | "high-oi"
  | "high-liquidity"
  | "high-volatility"
  | "breakout"
  | "breakdown"
  | "strong-bullish"
  | "strong-bearish"
  | "high-opportunity"
  | "watch-only";

type CombineMode = "AND" | "OR";

type SortKey =
  | "symbol"
  | "price"
  | "change_24h"
  | "volume_24h"
  | "rsi_1h"
  | "adx"
  | "confidence"
  | "vs_btc"
  | "rvol"
  | "atr_pct"
  | "oi_change_pct";

type ColumnKey =
  | "price"
  | "change_24h"
  | "volume"
  | "vs_btc"
  | "rvol"
  | "atr_pct"
  | "oi_change_pct"
  | "rsi"
  | "adx"
  | "confidence";

interface Thresholds {
  /** STRONG VS BTC: vs_btc must exceed this (percentage points). */
  vsBtc: number;
  /** HIGH VOLUME: volume_24h >= median(volume) * volumeFactor. */
  volumeFactor: number;
  /** HIGH RVOL: rvol >= this. */
  rvol: number;
  /** HIGH OI ACTIVITY: |oi_change_pct| >= this (percent). */
  oi: number;
  /** HIGH LIQUIDITY: (liquidity_usd ?? volume_24h) >= this (USD). */
  liquidity: number;
  /** HIGH VOLATILITY: atr_pct >= this (percent). */
  atrPct: number;
  /** HIGH OPPORTUNITY: max(long_score, short_score) >= this. */
  opportunity: number;
  /** Rows per page. */
  pageSize: number;
}

const DEFAULT_THRESHOLDS: Thresholds = {
  vsBtc: 2,
  volumeFactor: 1.5,
  rvol: 1.5,
  oi: 5,
  liquidity: 10_000_000,
  atrPct: 3,
  opportunity: 60,
  pageSize: 50,
};

const PAGE_SIZES = [25, 50, 100];

const DEFAULT_COLUMNS: Record<ColumnKey, boolean> = {
  price: true,
  change_24h: true,
  volume: true,
  vs_btc: true,
  rvol: false, // null until the metrics migration lands — off by default
  atr_pct: false,
  oi_change_pct: false,
  rsi: true,
  adx: true,
  confidence: true,
};

const STORAGE_KEYS = {
  thresholds: "mp-scanner-thresholds-v1",
  presets: "mp-scanner-presets-v1",
  columns: "mp-scanner-columns-v1",
} as const;

interface ColumnDef {
  key: ColumnKey;
  label: string;
  /** Sort key; omit for non-sortable columns. */
  sortKey?: SortKey;
  /** Responsive visibility classes (e.g. hidden on small screens). */
  responsive?: string;
  hint?: string;
}

/** Toggleable columns in table render order (Symbol + Signal are fixed). */
const COLUMN_DEFS: ColumnDef[] = [
  { key: "price", label: "Price", sortKey: "price" },
  { key: "change_24h", label: "24h %", sortKey: "change_24h" },
  {
    key: "volume",
    label: "Volume",
    sortKey: "volume_24h",
    responsive: "hidden md:table-cell",
  },
  {
    key: "vs_btc",
    label: "vs BTC",
    sortKey: "vs_btc",
    responsive: "hidden md:table-cell",
    hint: "24h coin change minus BTC 24h change",
  },
  {
    key: "rvol",
    label: "RVOL",
    sortKey: "rvol",
    responsive: "hidden md:table-cell",
    hint: "Relative volume (needs metrics migration)",
  },
  {
    key: "atr_pct",
    label: "ATR %",
    sortKey: "atr_pct",
    responsive: "hidden md:table-cell",
    hint: "Volatility (needs metrics migration)",
  },
  {
    key: "oi_change_pct",
    label: "OI %",
    sortKey: "oi_change_pct",
    responsive: "hidden md:table-cell",
    hint: "24h open-interest change (needs metrics migration)",
  },
  { key: "rsi", label: "RSI", sortKey: "rsi_1h" },
  { key: "adx", label: "ADX", sortKey: "adx", responsive: "hidden sm:table-cell" },
  { key: "confidence", label: "Conf.", sortKey: "confidence" },
];

interface FilterDef {
  key: FilterKey;
  label: string;
  hint: string;
  /** Availability counter shown inside the chip (rows that carry this field). */
  availKey?: "rvol" | "oi" | "atr" | "breakout" | "breakdown";
}

const FILTER_DEFS: FilterDef[] = [
  { key: "all", label: "All", hint: "Show every coin" },
  { key: "long", label: "Long Setup", hint: "direction = LONG" },
  { key: "short", label: "Short Setup", hint: "direction = SHORT" },
  {
    key: "strong-vs-btc",
    label: "Strong vs BTC",
    hint: "Outperforms BTC by more than the configured threshold",
  },
  {
    key: "high-volume",
    label: "High Volume",
    hint: "24h volume above the configured multiple of the universe median",
  },
  {
    key: "high-rvol",
    label: "High RVOL",
    hint: "Relative volume above threshold (nulls excluded)",
    availKey: "rvol",
  },
  {
    key: "high-oi",
    label: "High OI Activity",
    hint: "Absolute 24h OI change above threshold (nulls excluded)",
    availKey: "oi",
  },
  {
    key: "high-liquidity",
    label: "High Liquidity",
    hint: "Order-book depth (or 24h volume fallback) above threshold",
  },
  {
    key: "high-volatility",
    label: "High Volatility",
    hint: "ATR % above threshold (nulls excluded)",
    availKey: "atr",
  },
  {
    key: "breakout",
    label: "Breakout",
    hint: "Scanner flagged a breakout",
    availKey: "breakout",
  },
  {
    key: "breakdown",
    label: "Breakdown",
    hint: "Scanner flagged a breakdown",
    availKey: "breakdown",
  },
  {
    key: "strong-bullish",
    label: "Strong Bullish",
    hint: "LONG + outperforming BTC + RSI 1h >= 55",
  },
  {
    key: "strong-bearish",
    label: "Strong Bearish",
    hint: "SHORT + underperforming BTC + RSI 1h <= 45",
  },
  {
    key: "high-opportunity",
    label: "High Opportunity",
    hint: "max(long score, short score) above threshold",
  },
  {
    key: "watch-only",
    label: "Watch Only",
    hint: "Rows without an actionable LONG/SHORT decision",
  },
];

interface ScannerPreset {
  id: string;
  name: string;
  chips: FilterKey[]; // never contains "all"
  thresholds: Thresholds;
  combine: CombineMode;
}

// ====== Helpers ====== //

/**
 * breakout_flag arrives as "BREAKOUT" | "BREAKDOWN" | null once the metrics
 * migration lands; the legacy encoding was boolean. Normalize both.
 */
function breakoutLabel(c: CoinRow): "BREAKOUT" | "BREAKDOWN" | null {
  const raw: unknown = c.breakout_flag;
  if (typeof raw === "string") {
    const v = raw.trim().toUpperCase();
    if (v === "BREAKOUT") return "BREAKOUT";
    if (v === "BREAKDOWN") return "BREAKDOWN";
    return null;
  }
  if (raw === true) return "BREAKOUT";
  if (raw === false) return "BREAKDOWN";
  return null;
}

function makePredicate(
  key: FilterKey,
  t: Thresholds,
  volumeMedian: number,
): (c: CoinRow) => boolean {
  return (c: CoinRow): boolean => {
    const dir = (c.direction ?? "").toUpperCase();
    switch (key) {
      case "long":
        return dir === "LONG";
      case "short":
        return dir === "SHORT";
      case "strong-vs-btc":
        // REAL relative strength: null vs_btc can never qualify.
        return c.vs_btc != null && c.vs_btc > t.vsBtc;
      case "high-volume":
        return (
          (c.volume_24h ?? 0) > 0 &&
          (c.volume_24h ?? 0) >= volumeMedian * t.volumeFactor
        );
      case "high-rvol":
        return c.rvol != null && c.rvol >= t.rvol;
      case "high-oi":
        return c.oi_change_pct != null && Math.abs(c.oi_change_pct) >= t.oi;
      case "high-liquidity":
        return (c.liquidity_usd ?? c.volume_24h ?? 0) >= t.liquidity;
      case "high-volatility":
        return c.atr_pct != null && c.atr_pct >= t.atrPct;
      case "breakout":
        return breakoutLabel(c) === "BREAKOUT";
      case "breakdown":
        return breakoutLabel(c) === "BREAKDOWN";
      case "strong-bullish":
        return (
          dir === "LONG" &&
          c.vs_btc != null &&
          c.vs_btc > 0 &&
          c.rsi_1h != null &&
          c.rsi_1h >= 55
        );
      case "strong-bearish":
        return (
          dir === "SHORT" &&
          c.vs_btc != null &&
          c.vs_btc < 0 &&
          c.rsi_1h != null &&
          c.rsi_1h <= 45
        );
      case "high-opportunity":
        return Math.max(c.long_score ?? 0, c.short_score ?? 0) >= t.opportunity;
      case "watch-only":
        return dir !== "LONG" && dir !== "SHORT";
      default:
        return true;
    }
  };
}

function medianOf(values: number[]): number {
  const v = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (v.length === 0) return 0;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 === 0 ? (v[mid - 1] + v[mid]) / 2 : v[mid];
}

function sortValue(c: CoinRow, key: SortKey): number | string | null {
  switch (key) {
    case "symbol":
      return baseSymbol(c.symbol);
    case "price":
      return c.price ?? c.entry_price ?? null;
    case "change_24h":
      return c.change_24h ?? null;
    case "volume_24h":
      return c.volume_24h ?? null;
    case "rsi_1h":
      return c.rsi_1h ?? null;
    case "adx":
      return c.adx ?? null;
    case "confidence":
      return c.confidence ?? null;
    case "vs_btc":
      return c.vs_btc ?? null;
    case "rvol":
      return c.rvol ?? null;
    case "atr_pct":
      return c.atr_pct ?? null;
    case "oi_change_pct":
      return c.oi_change_pct ?? null;
    default:
      return null;
  }
}

function computeStats(list: CoinRow[]) {
  const longs = list.filter((c) => (c.direction ?? "").toUpperCase() === "LONG").length;
  const shorts = list.filter((c) => (c.direction ?? "").toUpperCase() === "SHORT").length;
  // confidence is stored as a 0..1 fraction — keep the average a fraction
  // here and scale at the display site so "53%" means 0.53, not 0.53%.
  const avgConf =
    list.length > 0
      ? list.reduce((s, c) => s + (c.confidence ?? 0), 0) / list.length
      : 0;
  return { total: list.length, longs, shorts, avgConf: avgConf * 100 };
}

function loadJson(key: string): unknown {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function saveJson(key: string, value: unknown): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or unavailable — settings simply stay session-only */
  }
}

function sanitizeThresholds(raw: unknown): Thresholds {
  const out: Thresholds = { ...DEFAULT_THRESHOLDS };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  (Object.keys(DEFAULT_THRESHOLDS) as (keyof Thresholds)[]).forEach((k) => {
    const n = Number(r[k]);
    if (Number.isFinite(n) && n >= 0) {
      (out[k] as number) = n;
    }
  });
  if (!PAGE_SIZES.includes(out.pageSize)) out.pageSize = DEFAULT_THRESHOLDS.pageSize;
  return out;
}

function sanitizeColumns(raw: unknown): Record<ColumnKey, boolean> {
  const out: Record<ColumnKey, boolean> = { ...DEFAULT_COLUMNS };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  (Object.keys(DEFAULT_COLUMNS) as ColumnKey[]).forEach((k) => {
    if (typeof r[k] === "boolean") out[k] = r[k] as boolean;
  });
  return out;
}

const VALID_FILTER_KEYS = new Set(
  FILTER_DEFS.filter((f) => f.key !== "all").map((f) => f.key),
);

function sanitizePresets(raw: unknown): ScannerPreset[] {
  if (!Array.isArray(raw)) return [];
  const out: ScannerPreset[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const name = typeof r.name === "string" ? r.name : "";
    if (!name) continue;
    const chips = Array.isArray(r.chips)
      ? (r.chips.filter(
          (k): k is FilterKey =>
            typeof k === "string" && VALID_FILTER_KEYS.has(k as FilterKey),
        ) as FilterKey[])
      : [];
    out.push({
      id:
        typeof r.id === "string" && r.id
          ? r.id
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      chips,
      thresholds: sanitizeThresholds(r.thresholds),
      combine: r.combine === "OR" ? "OR" : "AND",
    });
  }
  return out;
}

function newPresetId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// ====== UI building blocks (module scope — never inside the page) ====== //

function SortHeader({
  label,
  sort,
  sortKey,
  sortDir,
  onSort,
  title,
}: {
  label: string;
  sort?: SortKey;
  sortKey: SortKey;
  sortDir: "asc" | "desc";
  onSort: (key: SortKey) => void;
  title?: string;
}) {
  const active = sort != null && sortKey === sort;
  return (
    <button
      type="button"
      onClick={sort ? () => onSort(sort) : undefined}
      title={title}
      className={cn(
        "inline-flex items-center gap-1 text-xs font-medium uppercase tracking-wide transition-colors",
        active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
      disabled={!sort}
    >
      {label}
      {sort &&
        (active ? (
          sortDir === "asc" ? (
            <ArrowUp className="size-3" />
          ) : (
            <ArrowDown className="size-3" />
          )
        ) : (
          <ArrowUpDown className="size-3 opacity-50" />
        ))}
    </button>
  );
}

function CombineToggle({
  value,
  onChange,
}: {
  value: CombineMode;
  onChange: (mode: CombineMode) => void;
}) {
  return (
    <div
      className="inline-flex h-8 shrink-0 overflow-hidden rounded-md border border-border"
      role="group"
      aria-label="Combine mode for multiple filters"
    >
      {(["AND", "OR"] as CombineMode[]).map((m) => (
        <button
          key={m}
          type="button"
          onClick={() => onChange(m)}
          aria-pressed={value === m}
          className={cn(
            "px-3 text-xs font-medium transition-colors",
            value === m
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          {m}
        </button>
      ))}
    </div>
  );
}

function MiniStat({
  label,
  value,
  valueClass,
  filteredValue,
  showFiltered,
}: {
  label: string;
  value: string;
  valueClass?: string;
  filteredValue: string;
  showFiltered: boolean;
}) {
  return (
    <Card className="py-3">
      <CardContent className="px-4 py-1">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
            {label}
          </p>
          {showFiltered && (
            <span
              className="rounded bg-secondary px-1.5 py-0.5 text-[9px] text-muted-foreground"
              title="Count within the active filters"
            >
              filtered: {filteredValue}
            </span>
          )}
        </div>
        <p
          className={cn(
            "font-mono text-lg font-semibold tabular-nums",
            valueClass,
          )}
        >
          {value}
        </p>
      </CardContent>
    </Card>
  );
}

function ThresholdField({
  id,
  label,
  hint,
  value,
  min = 0,
  step = 1,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  value: number;
  min?: number;
  step?: number;
  onChange: (n: number) => void;
}) {
  return (
    <div className="space-y-1">
      <label
        htmlFor={id}
        className="block text-[11px] font-medium text-muted-foreground"
      >
        {label}
      </label>
      <Input
        id={id}
        type="number"
        inputMode="decimal"
        value={value}
        min={min}
        step={step}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw.trim() === "") return; // keep previous value while cleared
          const n = Number(raw);
          if (Number.isFinite(n) && n >= min) onChange(n);
        }}
        className="h-8"
      />
      {hint && <p className="text-[10px] leading-snug text-muted-foreground">{hint}</p>}
    </div>
  );
}

// ====== Page ====== //

export default function ScannerPage() {
  const router = useRouter();
  const [coins, setCoins] = useState<CoinRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<FilterKey[]>([]); // "all" === []
  const [combine, setCombine] = useState<CombineMode>("AND");
  const [thresholds, setThresholds] = useState<Thresholds>(DEFAULT_THRESHOLDS);
  const [presets, setPresets] = useState<ScannerPreset[]>([]);
  const [presetName, setPresetName] = useState("");
  const [visibleCols, setVisibleCols] = useState<Record<ColumnKey, boolean>>(
    DEFAULT_COLUMNS,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>("confidence");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const reqId = useRef(0);
  const [miniTf, setMiniTf] = useState<MiniTf>("D");
  const [watchState, setWatchState] = useState<
    Record<string, "pending" | "added" | "error">
  >({});
  const [watchMsg, setWatchMsg] = useState<string | null>(null);

  const addToWatchlist = useCallback(
    async (
      sym: string,
      direction: string,
      entry: number | null,
      stop: number | null,
    ) => {
      setWatchState((s) => ({ ...s, [sym]: "pending" }));
      try {
        const r = await api.addWatch({
          symbol: sym,
          direction:
            direction === "LONG" || direction === "SHORT" ? direction : "WATCH",
          entry_price: entry,
          stop_loss: stop,
        });
        if (r.ok) {
          setWatchState((s) => ({ ...s, [sym]: "added" }));
          setWatchMsg(`${sym} added to the watchlist.`);
        } else {
          setWatchState((s) => ({ ...s, [sym]: "error" }));
          setWatchMsg(`${sym}: ${r.error ?? "failed to add"}`);
        }
      } catch (err) {
        setWatchState((s) => ({ ...s, [sym]: "error" }));
        setWatchMsg(
          `${sym}: ${err instanceof Error ? err.message : "failed to add"}`,
        );
      }
    },
    [],
  );

  const load = useCallback(async () => {
    const id = ++reqId.current;
    try {
      const data = await api.coins();
      if (id !== reqId.current) return;
      setCoins(data.coins);
      // Do NOT reset the page on refresh — a user on page 3 pressing
      // Refresh should stay where they are. The clamp effect below keeps
      // the index valid when filters shrink the row count.
      setError(null);
    } catch (err) {
      if (id !== reqId.current) return;
      setError(err instanceof ApiError ? err.message : "Failed to load coins");
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, []);

  // Manual refresh shows the skeleton again (event handler, not an effect).
  const refresh = () => {
    setLoading(true);
    void load();
  };

  useEffect(() => {
    // Defer the initial fetch to a macrotask so the effect body stays
    // setState-free (react-hooks/set-state-in-effect).
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  // Restore persisted settings AFTER hydration (deferred one tick) so the
  // server-rendered markup always matches the client's first render.
  useEffect(() => {
    const t = setTimeout(() => {
      const th = sanitizeThresholds(loadJson(STORAGE_KEYS.thresholds));
      setThresholds(th);
      setVisibleCols(sanitizeColumns(loadJson(STORAGE_KEYS.columns)));
      setPresets(sanitizePresets(loadJson(STORAGE_KEYS.presets)));
    }, 0);
    return () => clearTimeout(t);
  }, []);

  // ====== Derived data ====== //

  const volumeMedian = useMemo(
    () => medianOf(coins.map((c) => c.volume_24h ?? 0)),
    [coins],
  );

  const avail = useMemo(
    () => ({
      rvol: coins.filter((c) => c.rvol != null).length,
      oi: coins.filter((c) => c.oi_change_pct != null).length,
      atr: coins.filter((c) => c.atr_pct != null).length,
      breakout: coins.filter((c) => breakoutLabel(c) === "BREAKOUT").length,
      breakdown: coins.filter((c) => breakoutLabel(c) === "BREAKDOWN").length,
    }),
    [coins],
  );

  const filtered = useMemo(() => {
    let list = coins;

    const q = query.trim().toUpperCase();
    if (q) {
      list = list.filter(
        (c) =>
          baseSymbol(c.symbol).includes(q) ||
          (c.name ?? "").toUpperCase().includes(q),
      );
    }

    if (selected.length > 0) {
      const preds = selected.map((k) => makePredicate(k, thresholds, volumeMedian));
      list = list.filter((c) =>
        combine === "AND"
          ? preds.every((p) => p(c))
          : preds.some((p) => p(c)),
      );
    }

    return list;
  }, [coins, query, selected, combine, thresholds, volumeMedian]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    list.sort((a, b) => {
      if (sortKey === "symbol") {
        const r = baseSymbol(a.symbol).localeCompare(baseSymbol(b.symbol));
        return sortDir === "asc" ? r : -r;
      }
      const av = sortValue(a, sortKey);
      const bv = sortValue(b, sortKey);
      // Nulls always sort LAST, regardless of direction.
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      return sortDir === "asc"
        ? (av as number) - (bv as number)
        : (bv as number) - (av as number);
    });
    return list;
  }, [filtered, sortKey, sortDir]);

  const pageSize = thresholds.pageSize;
  const pageCount = Math.max(1, Math.ceil(sorted.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const rangeStart = (safePage - 1) * pageSize;
  const rangeEnd = Math.min(rangeStart + pageSize, sorted.length);
  const paged = useMemo(
    () => sorted.slice(rangeStart, rangeEnd),
    [sorted, rangeStart, rangeEnd],
  );
  // All pagination controls operate on safePage (not the raw `page` state),
  // so a stale index after a filter change can never consume a click —
  // no clamp effect is needed.

  const globalStats = useMemo(() => computeStats(coins), [coins]);
  const filteredStats = useMemo(() => computeStats(filtered), [filtered]);
  const filtersActive = selected.length > 0 || query.trim().length > 0;

  const emptyState = useMemo(() => {
    if (coins.length === 0) {
      return {
        title: "Scanner database is empty",
        message:
          "No coins have been stored yet — trigger a scan from the Dashboard to populate the universe.",
      };
    }
    if (selected.length === 1 && selected[0] === "watch-only") {
      return {
        title: "No watch-state rows",
        message:
          "Watch-state tracking arrives in a later stage — every stored row currently carries a LONG/SHORT decision.",
      };
    }
    const notes: string[] = [];
    if (selected.includes("high-rvol") && avail.rvol === 0) notes.push("RVOL");
    if (selected.includes("high-oi") && avail.oi === 0) notes.push("OI change");
    if (selected.includes("high-volatility") && avail.atr === 0) notes.push("ATR %");
    if (
      (selected.includes("breakout") || selected.includes("breakdown")) &&
      avail.breakout === 0 &&
      avail.breakdown === 0
    )
      notes.push("Breakout flags");
    const filterPart =
      selected.length > 0
        ? "No coins match the active filters. Try clearing filters or loosening thresholds in Filter Settings."
        : "No coins match your search query.";
    const dataPart =
      notes.length > 0
        ? ` ${notes.join(", ")} ${notes.length === 1 ? "is" : "are"} not populated yet — ${notes.length === 1 ? "this field becomes" : "these fields become"} available after the DB metrics migration.`
        : "";
    return { title: "No matching coins", message: filterPart + dataPart };
  }, [coins.length, selected, avail]);

  // ====== Handlers ====== //

  const toggleSort = (key: SortKey) => {
    setPage(1);
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  const toggleChip = (key: FilterKey) => {
    setPage(1);
    if (key === "all") {
      setSelected([]);
      return;
    }
    setSelected((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const changeCombine = (mode: CombineMode) => {
    setPage(1);
    setCombine(mode);
  };

  const clearFilters = () => {
    setPage(1);
    setSelected([]);
    setQuery("");
  };

  const patchThresholds = (patch: Partial<Thresholds>) => {
    setPage(1);
    setThresholds((prev) => {
      const next = { ...prev, ...patch };
      saveJson(STORAGE_KEYS.thresholds, next);
      return next;
    });
  };

  const resetThresholds = () => {
    setPage(1);
    setThresholds(DEFAULT_THRESHOLDS);
    saveJson(STORAGE_KEYS.thresholds, DEFAULT_THRESHOLDS);
  };

  const toggleColumn = (key: ColumnKey) => {
    setVisibleCols((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      saveJson(STORAGE_KEYS.columns, next);
      return next;
    });
  };

  const savePreset = () => {
    const name = presetName.trim();
    if (!name) return;
    const preset: ScannerPreset = {
      id: newPresetId(),
      name,
      chips: [...selected],
      thresholds,
      combine,
    };
    setPresets((prev) => {
      const next = [...prev, preset];
      saveJson(STORAGE_KEYS.presets, next);
      return next;
    });
    setPresetName("");
  };

  const applyPreset = (p: ScannerPreset) => {
    setPage(1);
    setSelected(p.chips.filter((k) => k !== "all"));
    setThresholds(p.thresholds);
    setCombine(p.combine);
  };

  const deletePreset = (id: string) => {
    setPresets((prev) => {
      const next = prev.filter((p) => p.id !== id);
      saveJson(STORAGE_KEYS.presets, next);
      return next;
    });
  };

  // ====== Render helpers ====== //

  const renderCell = (c: CoinRow, key: ColumnKey) => {
    switch (key) {
      case "price": {
        const price = c.price ?? c.entry_price ?? null;
        return price != null ? `$${formatPrice(price)}` : "—";
      }
      case "change_24h":
        return <ChangeText value={c.change_24h} />;
      case "volume":
        return formatCompactUsd(c.volume_24h);
      case "vs_btc":
        return <ChangeText value={c.vs_btc} />;
      case "rvol":
        return c.rvol != null ? c.rvol.toFixed(2) : "—";
      case "atr_pct":
        return c.atr_pct != null ? `${c.atr_pct.toFixed(2)}%` : "—";
      case "oi_change_pct":
        return <ChangeText value={c.oi_change_pct} />;
      case "rsi":
        return <RsiCell value={c.rsi_1h} />;
      case "adx":
        return c.adx != null ? c.adx.toFixed(1) : "—";
      case "confidence":
        return <ConfidenceBar value={c.confidence} />;
      default:
        return null;
    }
  };

  const activeColumns = COLUMN_DEFS.filter((col) => visibleCols[col.key]);
  const activeFilterDefs = FILTER_DEFS.filter((f) => f.key !== "all");

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 sm:py-8">
      {/* Heading */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
            <Radar className="size-5 text-primary" aria-hidden="true" />
            Coin Scanner
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Multi-timeframe technical scan across the top market-cap universe.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={refresh} disabled={loading}>
          <RefreshCw
            className={cn("size-3.5", loading && "animate-spin")}
            aria-hidden="true"
          />
          Refresh
        </Button>
      </div>

      {/* Stat row */}
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MiniStat
          label="Total"
          value={String(globalStats.total)}
          filteredValue={String(filteredStats.total)}
          showFiltered={filtersActive}
        />
        <MiniStat
          label="Longs"
          value={String(globalStats.longs)}
          valueClass="text-long"
          filteredValue={String(filteredStats.longs)}
          showFiltered={filtersActive}
        />
        <MiniStat
          label="Shorts"
          value={String(globalStats.shorts)}
          valueClass="text-short"
          filteredValue={String(filteredStats.shorts)}
          showFiltered={filtersActive}
        />
        <MiniStat
          label="Avg Conf."
          value={`${globalStats.avgConf.toFixed(0)}%`}
          filteredValue={`${filteredStats.avgConf.toFixed(0)}%`}
          showFiltered={filtersActive}
        />
      </div>

      {/* Controls */}
      <Card className="mt-4">
        <CardHeader className="gap-3 border-b px-4 py-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <CardTitle className="text-sm">Filters</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-56">
                <Search
                  className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  value={query}
                  onChange={(e) => {
                    setPage(1);
                    setQuery(e.target.value);
                  }}
                  placeholder="Search symbol or name…"
                  className="h-9 pl-8"
                  aria-label="Search coins by symbol or name"
                />
              </div>
              <Button
                variant="outline"
                size="sm"
                className="h-9"
                onClick={clearFilters}
                disabled={!filtersActive}
                title="Reset chips to All and clear the search (thresholds are kept)"
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                Clear Filters
              </Button>
              <MiniTfToggle value={miniTf} onChange={setMiniTf} />
              {/* Column visibility */}
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="h-9">
                    <Columns3 className="size-3.5" aria-hidden="true" />
                    Columns
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  className="w-60 max-h-80 overflow-y-auto custom-scroll p-3"
                >
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Visible columns
                  </p>
                  <div className="space-y-1.5">
                    {COLUMN_DEFS.map((col) => (
                      <label
                        key={col.key}
                        htmlFor={`col-${col.key}`}
                        className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-accent"
                      >
                        <Checkbox
                          id={`col-${col.key}`}
                          checked={visibleCols[col.key]}
                          onCheckedChange={() => toggleColumn(col.key)}
                          aria-label={`Toggle ${col.label} column`}
                        />
                        <span>{col.label}</span>
                      </label>
                    ))}
                  </div>
                  <p className="mt-2 border-t border-border pt-2 text-[10px] text-muted-foreground">
                    Symbol and Signal columns are always visible. Some columns
                    are still hidden on small screens.
                  </p>
                </PopoverContent>
              </Popover>
            </div>
          </div>

          {/* Filter chips + combine mode */}
          <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant={selected.length === 0 ? "default" : "outline"}
                size="sm"
                onClick={() => toggleChip("all")}
                title={FILTER_DEFS[0].hint}
                className="h-8"
                aria-pressed={selected.length === 0}
              >
                {FILTER_DEFS[0].label}
              </Button>
              {activeFilterDefs.map((f) => {
                const active = selected.includes(f.key);
                return (
                  <Button
                    key={f.key}
                    variant={active ? "default" : "outline"}
                    size="sm"
                    onClick={() => toggleChip(f.key)}
                    title={f.hint}
                    className="h-8"
                    aria-pressed={active}
                  >
                    {f.label}
                    {f.availKey && (
                      <span
                        className={cn(
                          "ml-1 rounded px-1 text-[9px] font-medium",
                          active
                            ? "bg-primary-foreground/20 text-primary-foreground"
                            : "bg-secondary text-muted-foreground",
                        )}
                        title={`Rows carrying this field: ${avail[f.availKey]}`}
                      >
                        ({avail[f.availKey]})
                      </span>
                    )}
                  </Button>
                );
              })}
            </div>
            <div className="flex items-center gap-3">
              <CombineToggle value={combine} onChange={changeCombine} />
              <span className="text-xs text-muted-foreground">
                {filtered.length} of {coins.length} coins
              </span>
            </div>
          </div>

          {/* Settings + presets */}
          <Collapsible open={settingsOpen} onOpenChange={setSettingsOpen}>
            <CollapsibleTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="-ml-2 h-8 gap-1.5 text-muted-foreground"
                aria-expanded={settingsOpen}
              >
                <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                Filter Settings
                <ChevronDown
                  className={cn(
                    "size-3.5 transition-transform",
                    settingsOpen && "rotate-180",
                  )}
                  aria-hidden="true"
                />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-2">
              <div className="rounded-md border border-border bg-secondary/30 p-3">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <ThresholdField
                    id="th-vs-btc"
                    label="Strong vs BTC > %"
                    value={thresholds.vsBtc}
                    step={0.5}
                    onChange={(n) => patchThresholds({ vsBtc: n })}
                    hint="Coin 24h change minus BTC 24h change"
                  />
                  <ThresholdField
                    id="th-volume"
                    label="High Volume × median"
                    value={thresholds.volumeFactor}
                    step={0.1}
                    min={0.1}
                    onChange={(n) => patchThresholds({ volumeFactor: n })}
                    hint={`Median 24h volume: ${formatCompactUsd(volumeMedian)}`}
                  />
                  <ThresholdField
                    id="th-rvol"
                    label="RVOL ≥"
                    value={thresholds.rvol}
                    step={0.1}
                    min={0.1}
                    onChange={(n) => patchThresholds({ rvol: n })}
                    hint="Relative volume (nulls excluded)"
                  />
                  <ThresholdField
                    id="th-oi"
                    label="|OI change| ≥ %"
                    value={thresholds.oi}
                    step={1}
                    onChange={(n) => patchThresholds({ oi: n })}
                    hint="Absolute 24h open-interest change (nulls excluded)"
                  />
                  <ThresholdField
                    id="th-liquidity"
                    label="Liquidity ≥ $"
                    value={thresholds.liquidity}
                    step={1_000_000}
                    onChange={(n) => patchThresholds({ liquidity: n })}
                    hint="Falls back to 24h volume when order-book depth is missing"
                  />
                  <ThresholdField
                    id="th-atr"
                    label="ATR % ≥"
                    value={thresholds.atrPct}
                    step={0.5}
                    onChange={(n) => patchThresholds({ atrPct: n })}
                    hint="ATR / price (nulls excluded)"
                  />
                  <ThresholdField
                    id="th-opportunity"
                    label="Opportunity score ≥"
                    value={thresholds.opportunity}
                    step={5}
                    onChange={(n) => patchThresholds({ opportunity: n })}
                    hint="max(long score, short score)"
                  />
                  <div className="space-y-1">
                    <label
                      htmlFor="th-page-size"
                      className="block text-[11px] font-medium text-muted-foreground"
                    >
                      Rows per page
                    </label>
                    <Select
                      value={String(thresholds.pageSize)}
                      onValueChange={(v) =>
                        patchThresholds({ pageSize: Number(v) })
                      }
                    >
                      <SelectTrigger
                        id="th-page-size"
                        className="h-8 w-full"
                        aria-label="Rows per page"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PAGE_SIZES.map((s) => (
                          <SelectItem key={s} value={String(s)}>
                            {s} rows
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-[10px] text-muted-foreground">
                      Persisted with the other settings
                    </p>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7"
                    onClick={resetThresholds}
                  >
                    <RotateCcw className="size-3" aria-hidden="true" />
                    Reset to defaults
                  </Button>
                </div>

                {/* Presets */}
                <div className="mt-3 border-t border-border pt-3">
                  <p className="mb-2 text-[11px] font-medium text-muted-foreground">
                    Presets — capture the active chips, thresholds and combine
                    mode
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={presetName}
                      onChange={(e) => setPresetName(e.target.value)}
                      placeholder="Preset name"
                      className="h-8 w-44"
                      aria-label="Preset name"
                      maxLength={40}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8"
                      onClick={savePreset}
                      disabled={!presetName.trim()}
                    >
                      <Save className="size-3.5" aria-hidden="true" />
                      Save
                    </Button>
                    {presets.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {presets.map((p) => (
                          <span
                            key={p.id}
                            className="inline-flex items-center overflow-hidden rounded-md border border-border"
                          >
                            <button
                              type="button"
                              onClick={() => applyPreset(p)}
                              title={`Apply preset "${p.name}" (${p.chips.length} filter${p.chips.length === 1 ? "" : "s"}, ${p.combine})`}
                              className="h-7 px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                            >
                              {p.name}
                            </button>
                            <button
                              type="button"
                              onClick={() => deletePreset(p.id)}
                              aria-label={`Delete preset ${p.name}`}
                              className="flex h-7 w-6 items-center justify-center border-l border-border text-muted-foreground transition-colors hover:bg-accent hover:text-short"
                            >
                              <X className="size-3" aria-hidden="true" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </CardHeader>
        <CardContent className="p-0">
          {watchMsg && (
            <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/40 px-4 py-2 text-xs">
              <span className="min-w-0 flex-1 truncate" role="status">
                {watchMsg}
              </span>
              <button
                type="button"
                onClick={() => setWatchMsg(null)}
                aria-label="Dismiss message"
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
          {loading ? (
            <div className="space-y-2 p-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : error ? (
            <div className="p-4">
              <ErrorState message={error} onRetry={refresh} />
            </div>
          ) : sorted.length === 0 ? (
            <EmptyState
              title={emptyState.title}
              message={emptyState.message}
              className="mx-4 my-6"
              icon={<Radar className="size-6" />}
            />
          ) : (
            <>
              <div className="max-h-[70vh] overflow-y-auto custom-scroll">
                <Table>
                  <TableHeader className="sticky top-0 z-10 bg-card">
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="w-[200px]">
                        <SortHeader
                          label="Symbol"
                          sort="symbol"
                          sortKey={sortKey}
                          sortDir={sortDir}
                          onSort={toggleSort}
                        />
                      </TableHead>
                      {activeColumns.map((col) => (
                        <TableHead
                          key={col.key}
                          className={cn("text-right", col.responsive)}
                        >
                          <SortHeader
                            label={col.label}
                            sort={col.sortKey}
                            sortKey={col.sortKey as SortKey}
                            sortDir={sortDir}
                            onSort={toggleSort}
                            title={col.hint}
                          />
                        </TableHead>
                      ))}
                      <TableHead>Signal</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {paged.map((coin) => {
                      const sym = baseSymbol(coin.symbol);
                      const href = `/coin/${encodeURIComponent(sym)}`;
                      const bl = breakoutLabel(coin);
                      return (
                        <TableRow
                          key={`${coin.symbol}-${coin.created_at}`}
                          className="cursor-pointer"
                          onClick={() => router.push(href)}
                        >
                          <TableCell className="font-medium">
                            <div className="flex items-center gap-2">
                              <span
                                className="hidden w-[96px] shrink-0 sm:block"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <MiniCandles symbol={sym} tf={miniTf} height={26} />
                              </span>
                              <span className="min-w-0">
                                <Link
                                  href={href}
                                  onClick={(e) => e.stopPropagation()}
                                  className="hover:underline"
                                >
                                  {sym}
                                </Link>
                                {coin.signal_strength && (
                                  <span className="ml-1 text-[10px] text-muted-foreground">
                                    {coin.signal_strength}
                                  </span>
                                )}
                              </span>
                            </div>
                          </TableCell>
                          {activeColumns.map((col) => (
                            <TableCell
                              key={col.key}
                              className={cn(
                                "text-right font-mono tabular-nums",
                                col.responsive,
                              )}
                            >
                              {renderCell(coin, col.key)}
                            </TableCell>
                          ))}
                          <TableCell>
                            <div className="flex items-center gap-1.5">
                              <DirectionBadge direction={coin.direction} />
                              {bl && (
                                <span
                                  className={cn(
                                    "rounded bg-secondary px-1 py-0 text-[9px] font-semibold uppercase",
                                    bl === "BREAKOUT"
                                      ? "text-long"
                                      : "text-short",
                                  )}
                                  title={`Scanner flag: ${bl}`}
                                >
                                  {bl}
                                </span>
                              )}
                              <button
                                type="button"
                                disabled={
                                  watchState[sym] === "pending" ||
                                  watchState[sym] === "added"
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void addToWatchlist(
                                    sym,
                                    coin.direction,
                                    coin.entry_price,
                                    coin.stop_loss,
                                  );
                                }}
                                title={
                                  watchState[sym] === "added"
                                    ? "Added to watchlist"
                                    : "Add to watchlist (with entry/stop levels)"
                                }
                                aria-label={`Add ${sym} to watchlist`}
                                className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-long"
                              >
                                <Star
                                  className={cn(
                                    "size-3.5",
                                    watchState[sym] === "added" && "fill-long text-long",
                                    watchState[sym] === "error" && "text-short",
                                  )}
                                  aria-hidden="true"
                                />
                              </button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              {/* Pagination */}
              <div className="flex flex-col items-center justify-between gap-2 border-t border-border px-4 py-3 sm:flex-row">
                <p className="text-xs text-muted-foreground" aria-live="polite">
                  Page {safePage} of {pageCount} · showing{" "}
                  {sorted.length === 0 ? 0 : rangeStart + 1}–{rangeEnd} of{" "}
                  {sorted.length}
                </p>
                <div className="flex items-center gap-1">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8"
                    onClick={() => setPage(Math.max(1, safePage - 1))}
                    disabled={safePage <= 1}
                    aria-label="Previous page"
                  >
                    <ChevronLeft className="size-3.5" aria-hidden="true" />
                    Prev
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8"
                    onClick={() => setPage(Math.min(pageCount, safePage + 1))}
                    disabled={safePage >= pageCount}
                    aria-label="Next page"
                  >
                    Next
                    <ChevronRight className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <p className="mt-3 text-center text-xs text-muted-foreground">
        Click any row to view the full multi-timeframe analysis for that coin.
        The mini chart (1D/1W) links to the same chart. The star adds the coin
        to your watchlist. Metric fields marked — are not populated yet (metrics
        migration pending).
      </p>
    </div>
  );
}
