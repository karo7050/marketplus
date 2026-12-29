// ====== Scanner Data Access Layer (Supabase JS) ======
// Reads directly from Supabase PostgreSQL using @supabase/supabase-js.
// Live prices are fetched from Binance public mirrors with CoinGecko fallback.
// All functions are server-side only.
//
// IMPORTANT (honesty rules):
// - Every metric that is not available is returned as `null` — never a
//   fabricated placeholder (no fake ADX/ATR/BOS values).
// - Cloudflare Workers cannot reach api.binance.com from their egress IPs,
//   so we try data-api.binance.vision first (public market-data mirror),
//   then api.binance.com, then CoinGecko for the major assets.

import { createClient, SupabaseClient } from "@supabase/supabase-js";

import {
  adx as adxIndicator,
  atr as atrIndicator,
  atrPct as atrPctIndicator,
  bollinger as bollingerIndicator,
  macd as macdIndicator,
  rsi as rsiIndicator,
  vwap as vwapIndicator,
  type Candle,
} from "./indicators";

// ====== Types ======

export interface MarketOverviewData {
  btc_price: number | null;
  btc_change_24h: number | null;
  eth_price: number | null;
  eth_change_24h: number | null;
  btc_funding: number | null;
  btc_oi: number | null;
  btc_ls_ratio: { long: number | null; short: number | null };
  price_source: string;
  timestamp?: string;
}

export interface SignalRow {
  id: number;
  symbol: string;
  direction: string;
  entry_price: number | null;
  stop_loss: number | null;
  target_1: number | null;
  target_2: number | null;
  target_3: number | null;
  risk_reward: number | null;
  confidence: number | null;
  signal_strength: string | null;
  long_score: number | null;
  short_score: number | null;
  rsi_1h: number | null;
  rsi_4h: number | null;
  reasons_pro: string[] | null;
  reasons_con: string[] | null;
  brain_reasoning: string | null;
  status: string;
  result: string | null;
  return_pct: number | null;
  created_at: string;
  settled_at: string | null;
  // Optional per-signal metrics — added by a pending migration; the columns
  // may NOT exist yet, so every access is defensive (select * + safe read).
  adx?: number | null;
  atr?: number | null;
  atr_pct?: number | null;
  rvol?: number | null;
  oi_change_pct?: number | null;
  funding_rate?: number | null;
  liquidity_usd?: number | null;
  breakout_flag?: boolean | null;
  market_regime?: string | null;
}

export interface NewsRow {
  id: number;
  title: string;
  title_fa: string | null;
  source: string | null;
  link: string | null;
  direction: string | null;
  impact: string | null;
  sentiment: string | null;
  keywords: string[] | null;
  published_at: string | null;
  created_at: string;
}

export interface PerformanceData {
  total_signals: number;
  wins: number;
  losses: number;
  win_rate: number;
  avg_win: number;
  avg_loss: number;
  profit_factor: number;
  max_drawdown: number;
  // Additive settlement-aware counters (settlement engine writes
  // result='WIN'|'LOSS'|'AMBIGUOUS', status='SETTLED'|'EXPIRED').
  settled_count: number;
  open_count: number;
  expired_count: number;
  ambiguous_count: number;
}

export interface CoinListRow extends SignalRow {
  price?: number | null;
  change_24h?: number | null;
  volume_24h?: number | null;
  /** 24h coin change minus BTC 24h change (percentage points); null when either side is unavailable. */
  vs_btc?: number | null;
  /** Coin display name — only present when the scanner universe table has it. */
  name?: string | null;
  /** Market cap (USD) — only present when the scanner universe table has it. */
  market_cap?: number | null;
  // adx / atr / atr_pct / rvol / oi_change_pct / funding_rate /
  // liquidity_usd / breakout_flag / market_regime are inherited from
  // SignalRow (optional — populated only when the columns exist).
}

/**
 * Honest "no analysis yet" row for universe coins that have no signal.
 * Every analytical field stays null — the UI shows N/A, never fake data.
 */
export const EMPTY_SIGNAL_ROW: SignalRow = {
  id: 0,
  symbol: "",
  direction: "WATCH",
  entry_price: null,
  stop_loss: null,
  target_1: null,
  target_2: null,
  target_3: null,
  risk_reward: null,
  confidence: null,
  signal_strength: null,
  long_score: null,
  short_score: null,
  rsi_1h: null,
  rsi_4h: null,
  reasons_pro: null,
  reasons_con: null,
  brain_reasoning: null,
  status: "WATCH",
  result: null,
  return_pct: null,
  created_at: "",
  settled_at: null,
};

export interface CoinAnalysisData {
  symbol: string;
  price: number | null;
  price_source: string;
  rsi_1h: number | null;
  rsi_4h: number | null;
  adx: number | null; // computed from 4h klines (Wilder ADX) — null on failure
  atr: number | null; // computed from 4h klines (Wilder ATR) — null on failure
  atr_pct?: number | null; // atr / last close * 100
  trend_1h: string | null;
  trend_4h: string | null;
  // Additive computed indicators (null when the kline source is unreachable
  // — the UI renders them as honest "Unavailable").
  macd?: {
    value: number;
    signal: number;
    hist: number;
    /** UI-compatible aliases (coin page reads .macd / .histogram). */
    macd: number;
    histogram: number;
  } | null;
  vwap?: number | null; // 1h klines, UTC session anchored
  bb?: { upper: number; mid: number; lower: number } | null; // 4h, 20/2
  rsi_1d?: number | null; // daily context (computed from 1d klines)
  trend_1d?: string | null;
  /** Where each computed indicator came from; null = not available. */
  indicators_source?: {
    adx: string | null;
    atr: string | null;
    macd: string | null;
    vwap: string | null;
    bb: string | null;
    rsi_1h: string | null;
    rsi_4h: string | null;
  };
  smc: {
    direction: string | null;
    score: number | null;
    structure: string | null; // not stored -> null (never fabricated)
  };
  derivatives: {
    oi: number | null;
    oi_change: number | null;
    funding: number | null;
    long_ratio: number | null;
    short_ratio: number | null;
    liquidations_long: number | null;
    liquidations_short: number | null;
  };
  last_signal_at: string | null;
  timestamp?: string;
}

export interface DeepHealth {
  status: "ok" | "degraded";
  version: string;
  time: string;
  runtime: string;
  checks: {
    supabase: {
      configured: boolean;
      connected: boolean;
      latency_ms: number | null;
      error: string | null;
    };
    prices: {
      ok: boolean;
      source: string;
      btc_price: number | null;
      error: string | null;
    };
    github: {
      configured: boolean;
      hint: string | null;
    };
  };
}

// ====== Supabase client (singleton) ======

let _client: SupabaseClient | null = null;

function getSupabase(): SupabaseClient | null {
  if (_client) return _client;

  const url = process.env.SUPABASE_URL?.trim();
  // Support both new (sb_publishable_/sb_secret_) and legacy (eyJ...) key formats
  const key =
    process.env.SUPABASE_SERVICE_KEY?.trim() ||
    process.env.SUPABASE_ANON_KEY?.trim();

  if (!url || !key) {
    return null;
  }

  try {
    _client = createClient(url, key, {
      auth: { persistSession: false },
    });
    return _client;
  } catch (err) {
    console.error("[scanner-data] Supabase init failed:", err);
    return null;
  }
}

/** Shared client for sibling modules (watchlist, agents, universe). */
export { getSupabase };

export function isSupabaseConfigured(): boolean {
  const url = process.env.SUPABASE_URL?.trim();
  const key =
    process.env.SUPABASE_SERVICE_KEY?.trim() ||
    process.env.SUPABASE_ANON_KEY?.trim();
  return Boolean(url && key);
}

export function isGithubConfigured(): boolean {
  return Boolean(process.env.GITHUB_TOKEN?.trim());
}

// ====== Helpers ======

function parseReasons(v: unknown): string[] | null {
  if (!v) return null;
  if (Array.isArray(v)) return v as string[];
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v);
      if (Array.isArray(parsed)) return parsed;
      return [parsed];
    } catch {
      return v
        .replace(/\|/g, "\n")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return null;
}

/** Defensive numeric read: accepts number or numeric string, else null. */
function optNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Defensive boolean read (handles boolean, 0/1, "true"/"false"). */
function optBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (v === "true") return true;
  if (v === "false") return false;
  return null;
}

/** Clamp a limit query param into 1..max (default fallback when invalid). */
function clampLimit(v: unknown, fallback: number, max = 500): number {
  const n = Math.trunc(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(1, n));
}

function toIso(v: unknown): string {
  if (!v) return "";
  if (typeof v === "string") return v;
  try {
    // Supabase returns ISO strings for timestamptz
    return String(v);
  } catch {
    return "";
  }
}

function formatSignalRow(row: Record<string, unknown>): SignalRow {
  return {
    id: Number(row.id ?? 0),
    symbol: String(row.symbol ?? ""),
    direction: String(row.direction ?? "NEUTRAL"),
    entry_price: (row.entry_price as number) ?? null,
    stop_loss: (row.stop_loss as number) ?? null,
    target_1: (row.target_1 as number) ?? null,
    target_2: (row.target_2 as number) ?? null,
    target_3: (row.target_3 as number) ?? null,
    risk_reward: (row.risk_reward as number) ?? null,
    confidence: (row.confidence as number) ?? null,
    signal_strength: (row.signal_strength as string) ?? null,
    long_score: (row.long_score as number) ?? null,
    short_score: (row.short_score as number) ?? null,
    rsi_1h: (row.rsi_1h as number) ?? null,
    rsi_4h: (row.rsi_4h as number) ?? null,
    reasons_pro: parseReasons(row.reasons_pro),
    reasons_con: parseReasons(row.reasons_con),
    brain_reasoning: (row.brain_reasoning as string) ?? null,
    status: String(row.status ?? "ACTIVE"),
    result: (row.result as string) ?? null,
    return_pct: (row.return_pct as number) ?? null,
    created_at: toIso(row.created_at),
    settled_at: row.settled_at ? toIso(row.settled_at) : null,
    // Optional metrics — safe reads: the columns may not exist yet and
    // select * simply omits them (undefined -> null).
    adx: optNum(row.adx),
    atr: optNum(row.atr),
    atr_pct: optNum(row.atr_pct),
    rvol: optNum(row.rvol),
    oi_change_pct: optNum(row.oi_change_pct),
    funding_rate: optNum(row.funding_rate),
    liquidity_usd: optNum(row.liquidity_usd),
    breakout_flag: optBool(row.breakout_flag),
    market_regime: typeof row.market_regime === "string" ? row.market_regime : null,
  };
}

function formatNewsRow(row: Record<string, unknown>): NewsRow {
  return {
    id: Number(row.id ?? 0),
    title: String(row.title ?? ""),
    title_fa: (row.title_fa as string) ?? null,
    source: (row.source as string) ?? null,
    link: (row.link as string) ?? null,
    direction: (row.direction as string) ?? null,
    impact: (row.impact as string) ?? null,
    sentiment: (row.sentiment as string) ?? null,
    keywords: parseReasons(row.keywords),
    published_at: row.published_at ? toIso(row.published_at) : null,
    created_at: toIso(row.created_at),
  };
}

// ====== Live prices (multi-source with fallbacks) ======
//
// Why not api.binance.com directly? Cloudflare Workers egress IPs are
// frequently blocked by Binance (HTTP 451), which made every price show
// as $0.000000 on the deployed dashboard. data-api.binance.vision is
// Binance's dedicated public market-data mirror and accepts these requests.

interface Ticker {
  price: number;
  change24h: number | null; // percent
  quoteVolume: number | null;
  source: string;
}

const BINANCE_HOSTS = ["https://data-api.binance.vision", "https://api.binance.com"];

const OKX_INTERVAL: Record<KlineInterval, string> = {
  "15": "15m",
  "60": "1H",
  "240": "4H",
  D: "1D",
  W: "1W",
};
// OKX /market/candles caps limit at 300 rows per request.
const OKX_MAX_LIMIT = 300;
const OKX_HOSTS = ["https://www.okx.com", "https://aws.okx.com"];

// Simple in-process cache so dashboard bursts do not hammer upstream APIs.
// (A single Worker isolate reuses this; misses simply fetch again.)
const tickerCache = new Map<string, { at: number; data: Ticker | null }>();
const TICKER_TTL_MS = 10_000;

// CoinGecko ids for the majors (fallback when both Binance mirrors fail).
const COINGECKO_IDS: Record<string, string> = {
  BTC: "bitcoin",
  ETH: "ethereum",
  BNB: "binancecoin",
  SOL: "solana",
  XRP: "ripple",
  ADA: "cardano",
  DOGE: "dogecoin",
  AVAX: "avalanche-2",
  DOT: "polkadot",
  LINK: "chainlink",
  TRX: "tron",
  TON: "the-open-network",
  ONDO: "ondo-finance",
  FET: "artificial-superintelligence-alliance",
  XLM: "stellar",
};

async function fetchWithTimeout(url: string, ms = 8000): Promise<Response | null> {
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), ms);
    const res = await fetch(url, {
      signal: controller.signal,
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    clearTimeout(t);
    return res;
  } catch (err) {
    console.error("[scanner-data] fetch failed:", url, err instanceof Error ? err.message : err);
    return null;
  }
}

async function fetchBinanceTicker(binSymbol: string): Promise<Ticker | null> {
  for (const host of BINANCE_HOSTS) {
    const res = await fetchWithTimeout(
      `${host}/api/v3/ticker/24hr?symbol=${encodeURIComponent(binSymbol)}`,
    );
    if (!res) {
      console.error("[scanner-data] binance fetch-failed:", host);
      continue;
    }
    if (!res.ok) {
      console.error("[scanner-data] binance status:", res.status, host);
      continue;
    }
    try {
      const j = (await res.json()) as {
        lastPrice?: string;
        priceChangePercent?: string;
        quoteVolume?: string;
      };
      const price = parseFloat(j.lastPrice ?? "");
      if (!Number.isFinite(price) || price <= 0) continue;
      const changeRaw = parseFloat(j.priceChangePercent ?? "");
      const volRaw = parseFloat(j.quoteVolume ?? "");
      return {
        price,
        change24h: Number.isFinite(changeRaw) ? changeRaw : null,
        quoteVolume: Number.isFinite(volRaw) ? volRaw : null,
        source: host.includes("binance.vision") ? "binance.vision" : "binance",
      };
    } catch {
      continue;
    }
  }
  return null;
}

// Bybit spot ticker — same exchange the scanner uses, so prices stay
// consistent between the scanner pipeline and the dashboard.
async function fetchBybitTicker(binSymbol: string): Promise<Ticker | null> {
  const res = await fetchWithTimeout(
    `https://api.bybit.com/v5/market/tickers?category=spot&symbol=${encodeURIComponent(binSymbol)}`,
  );
  if (!res) {
    console.error("[scanner-data] bybit fetch-failed");
    return null;
  }
  if (!res.ok) {
    console.error("[scanner-data] bybit status:", res.status);
    return null;
  }
  try {
    const j = (await res.json()) as {
      retCode?: number;
      result?: {
        list?: Array<{ lastPrice?: string; price24hPcnt?: string; turnover24h?: string }>;
      };
    };
    const row = j.result?.list?.[0];
    const price = parseFloat(row?.lastPrice ?? "");
    if (j.retCode !== 0 || !Number.isFinite(price) || price <= 0) return null;
    const pctRaw = parseFloat(row?.price24hPcnt ?? "");
    const volRaw = parseFloat(row?.turnover24h ?? "");
    return {
      price,
      // Bybit reports the 24h change as a fraction (0.0123 = +1.23%)
      change24h: Number.isFinite(pctRaw) ? pctRaw * 100 : null,
      quoteVolume: Number.isFinite(volRaw) ? volRaw : null,
      source: "bybit",
    };
  } catch {
    return null;
  }
}

// Coinbase public stats (USD pairs). Second-line fallback for the majors.
async function fetchCoinbaseTicker(binSymbol: string): Promise<Ticker | null> {
  const m = binSymbol.match(/^([A-Z0-9]+)USDT?$/);
  if (!m) return null;
  const base = m[1];
  const res = await fetchWithTimeout(
    `https://api.exchange.coinbase.com/products/${encodeURIComponent(base)}-USD/stats`,
  );
  if (!res) {
    console.error("[scanner-data] coinbase fetch-failed");
    return null;
  }
  if (!res.ok) {
    console.error("[scanner-data] coinbase status:", res.status);
    return null;
  }
  try {
    const j = (await res.json()) as { open?: string; last?: string };
    const last = parseFloat(j.last ?? "");
    const open = parseFloat(j.open ?? "");
    if (!Number.isFinite(last) || last <= 0) return null;
    const change =
      Number.isFinite(last) && Number.isFinite(open) && open > 0
        ? ((last - open) / open) * 100
        : null;
    return { price: last, change24h: change, quoteVolume: null, source: "coinbase" };
  } catch {
    return null;
  }
}

async function fetchCoingeckoTicker(base: string): Promise<Ticker | null> {
  const id = COINGECKO_IDS[base.toUpperCase()];
  if (!id) return null;
  const res = await fetchWithTimeout(
    `https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd&include_24hr_change=true`,
  );
  if (!res) {
    console.error("[scanner-data] coingecko fetch-failed");
    return null;
  }
  if (!res.ok) {
    console.error("[scanner-data] coingecko status:", res.status);
    return null;
  }
  try {
    const j = (await res.json()) as Record<string, { usd?: number; usd_24h_change?: number }>;
    const entry = j[id];
    const price = entry?.usd;
    if (!Number.isFinite(price)) return null;
    return {
      price: price as number,
      change24h: Number.isFinite(entry?.usd_24h_change) ? (entry?.usd_24h_change as number) : null,
      quoteVolume: null,
      source: "coingecko",
    };
  } catch {
    return null;
  }
}

async function getTicker(symbol: string): Promise<Ticker | null> {
  const key = symbol.toUpperCase();
  const cached = tickerCache.get(key);
  const now = Date.now();
  if (cached && now - cached.at < TICKER_TTL_MS) {
    return cached.data;
  }

  const binSymbol = key.replace("/", "").toUpperCase();
  const base = key.split("/")[0];

  let data: Ticker | null = await fetchBinanceTicker(binSymbol);
  if (!data) {
    data = await fetchBybitTicker(binSymbol);
  }
  if (!data) {
    data = await fetchCoinbaseTicker(binSymbol);
  }
  if (!data) {
    data = await fetchCoingeckoTicker(base);
  }

  tickerCache.set(key, { at: now, data });
  // Opportunistic cache cleanup
  if (tickerCache.size > 500) {
    for (const [k, v] of tickerCache) {
      if (now - v.at > TICKER_TTL_MS * 10) tickerCache.delete(k);
    }
  }
  return data;
}

// ====== Batched ticker map (ONE request for every USDT ticker) ======
//
// Primary: GET {binance.vision}/api/v3/ticker/24hr (no symbol param)
//   -> returns ALL spot tickers in one response (verified via curl:
//      804 USDT pairs; fields: symbol, lastPrice, priceChangePercent
//      [% number as string], quoteVolume [quote-asset volume as string]).
//      binance.vision is Binance's public market-data mirror and the only
//      Binance host that reliably accepts Cloudflare Workers egress.
// Secondary: Bybit GET /v5/market/tickers?category=spot
//   -> all spot tickers in one request; fields: symbol, lastPrice,
//      price24hPcnt (FRACTION — 0.0123 = +1.23%), turnover24h (quote volume).
// Callers degrade gracefully: on total failure the map is empty and
// coins() falls back to the per-coin chain below.

interface TickerEntry {
  price: number;
  change24h: number | null; // percent
  quoteVolume: number | null; // quote-asset (USD) volume
}

export type { TickerEntry };

const tickerMapCache = new Map<string, { at: number; data: Map<string, TickerEntry> }>();
const TICKER_MAP_TTL_MS = 60_000;

function buildMapFromBinanceAllTickers(
  arr: Array<{ symbol?: string; lastPrice?: string; priceChangePercent?: string; quoteVolume?: string }>,
): Map<string, TickerEntry> {
  const map = new Map<string, TickerEntry>();
  for (const t of arr) {
    const sym = typeof t.symbol === "string" ? t.symbol : "";
    if (!sym.endsWith("USDT")) continue;
    const price = parseFloat(t.lastPrice ?? "");
    if (!Number.isFinite(price) || price <= 0) continue;
    const change = parseFloat(t.priceChangePercent ?? "");
    const vol = parseFloat(t.quoteVolume ?? "");
    map.set(`${sym.slice(0, -4)}/USDT`, {
      price,
      change24h: Number.isFinite(change) ? change : null,
      quoteVolume: Number.isFinite(vol) ? vol : null,
    });
  }
  return map;
}

function buildMapFromBybitAllTickers(
  list: Array<{ symbol?: string; lastPrice?: string; price24hPcnt?: string; turnover24h?: string }>,
): Map<string, TickerEntry> {
  const map = new Map<string, TickerEntry>();
  for (const t of list) {
    const sym = typeof t.symbol === "string" ? t.symbol : "";
    if (!sym.endsWith("USDT")) continue;
    const price = parseFloat(t.lastPrice ?? "");
    if (!Number.isFinite(price) || price <= 0) continue;
    const pc = parseFloat(t.price24hPcnt ?? "");
    const vol = parseFloat(t.turnover24h ?? "");
    map.set(`${sym.slice(0, -4)}/USDT`, {
      price,
      // Bybit reports the 24h change as a fraction (0.0123 = +1.23%)
      change24h: Number.isFinite(pc) ? pc * 100 : null,
      quoteVolume: Number.isFinite(vol) ? vol : null,
    });
  }
  return map;
}

/**
 * Map of "BASE/USDT" -> live ticker for EVERY listed USDT spot pair.
 * One upstream request, cached 60s. Empty map on failure (callers fall
 * back to the per-coin price chain).
 */
export async function getTickerMap(): Promise<Map<string, TickerEntry>> {
  const cached = tickerMapCache.get("all");
  const now = Date.now();
  if (cached && now - cached.at < TICKER_MAP_TTL_MS) {
    return cached.data;
  }

  let map = new Map<string, TickerEntry>();

  // 1) Binance public market-data mirror (all tickers, one request).
  for (const host of BINANCE_HOSTS) {
    const res = await fetchWithTimeout(`${host}/api/v3/ticker/24hr`, 8000);
    if (!res || !res.ok) continue;
    try {
      const arr = (await res.json()) as Array<{
        symbol?: string;
        lastPrice?: string;
        priceChangePercent?: string;
        quoteVolume?: string;
      }>;
      if (Array.isArray(arr)) {
        map = buildMapFromBinanceAllTickers(arr);
        if (map.size > 0) break;
      }
    } catch {
      continue;
    }
  }

  // 2) Bybit (all spot tickers, one request) — used when Binance is blocked.
  if (map.size === 0) {
    const res = await fetchWithTimeout(
      "https://api.bybit.com/v5/market/tickers?category=spot",
      8000,
    );
    if (res && res.ok) {
      try {
        const j = (await res.json()) as {
          retCode?: number;
          result?: { list?: Array<{ symbol?: string; lastPrice?: string; price24hPcnt?: string; turnover24h?: string }> };
        };
        if (j.retCode === 0 && Array.isArray(j.result?.list)) {
          map = buildMapFromBybitAllTickers(j.result!.list!);
        }
      } catch {
        /* fall through with an empty map */
      }
    }
  }

  tickerMapCache.set("all", { at: now, data: map });
  return map;
}

// ====== Klines (for real server-side indicator computation) ======
//
// Primary:  Bybit v5 spot kline — GET /v5/market/kline?category=spot&symbol=BASEUSDT&interval=15|60|240|D&limit=N
//           -> result.list = [startTime, open, high, low, close, volume, turnover], NEWEST first.
// Fallback: Binance public mirror — GET {host}/api/v3/klines?symbol=BASEUSDT&interval=15m|1h|4h|1d&limit=N
//           -> [openTime, open, high, low, close, volume, ...], oldest first.
//           (Both field layouts verified via curl during development; rows are
//           normalized and sorted ascending regardless of provider order.)

export type KlineInterval = "15" | "60" | "240" | "D" | "W";

export interface KlineResult {
  source: string; // "bybit" | "binance.vision" | "binance"
  candles: Candle[];
}

const klineCache = new Map<string, { at: number; data: KlineResult | null }>();
const KLINE_TTL_MS = 60_000;

const BYBIT_INTERVAL: Record<KlineInterval, string> = {
  "15": "15",
  "60": "60",
  "240": "240",
  D: "D",
  W: "W",
};

const BINANCE_INTERVAL: Record<KlineInterval, string> = {
  "15": "15m",
  "60": "1h",
  "240": "4h",
  D: "1d",
  W: "1w",
};

function parseCandles(rows: unknown[][]): Candle[] {
  const out: Candle[] = [];
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const time = optNum(r[0]);
    const open = optNum(r[1]);
    const high = optNum(r[2]);
    const low = optNum(r[3]);
    const close = optNum(r[4]);
    const volume = optNum(r[5]);
    if (time == null || open == null || high == null || low == null || close == null) {
      continue;
    }
    out.push({
      time: time < 1e11 ? time * 1000 : time, // unix seconds -> ms
      open,
      high,
      low,
      close,
      volume: volume ?? 0,
    });
  }
  // Normalize order to ascending time (Bybit ships newest-first).
  out.sort((a, b) => a.time - b.time);
  return out;
}

/**
 * Fetch spot klines for a base symbol (e.g. "BTC"). Bybit first, then OKX,
 * then the Binance public mirror. Cached per symbol+interval+limit for 60s;
 * returns null when all providers fail (honest unavailability).
 */
export async function fetchKlines(
  base: string,
  interval: KlineInterval,
  limit = 200,
): Promise<KlineResult | null> {
  const sym = `${base.toUpperCase().replace("/", "")}USDT`;
  const key = `${sym}:${interval}:${limit}`;
  const now = Date.now();
  const cached = klineCache.get(key);
  if (cached && now - cached.at < KLINE_TTL_MS) {
    return cached.data;
  }

  let result: KlineResult | null = null;

  // 1) Bybit v5 spot kline (free, no auth).
  const bybit = await fetchWithTimeout(
    `https://api.bybit.com/v5/market/kline?category=spot&symbol=${encodeURIComponent(sym)}&interval=${BYBIT_INTERVAL[interval]}&limit=${limit}`,
    8000,
  );
  if (bybit && bybit.ok) {
    try {
      const j = (await bybit.json()) as {
        retCode?: number;
        result?: { list?: unknown[][] };
      };
      if (j.retCode === 0 && Array.isArray(j.result?.list) && j.result!.list!.length > 0) {
        const candles = parseCandles(j.result!.list!);
        if (candles.length > 0) result = { source: "bybit", candles };
      }
    } catch {
      /* fall through to binance */
    }
  }

  // 2) OKX public candles (free, no auth). Added 2026-12-27: Bybit started
  //    blocking Cloudflare-worker IPs on the kline endpoint while tickers kept
  //    working, and Binance rejects workers in several regions — with both
  //    down the chart honestly showed "unavailable" for every symbol. OKX
  //    public market data accepts cloud egress and restores the chain.
  if (!result) {
    const okxLimit = Math.min(limit, OKX_MAX_LIMIT);
    const okxInstId = `${sym.slice(0, -4)}-USDT`;
    for (const host of OKX_HOSTS) {
      const res = await fetchWithTimeout(
        `${host}/api/v5/market/candles?instId=${encodeURIComponent(okxInstId)}&bar=${OKX_INTERVAL[interval]}&limit=${okxLimit}`,
        8000,
      );
      if (!res || !res.ok) continue;
      try {
        const j = (await res.json()) as {
          code?: string;
          data?: unknown[][];
        };
        if (j.code === "0" && Array.isArray(j.data) && j.data.length > 0) {
          // OKX row: [ts, o, h, l, c, vol, volC, ...] newest-first — same
          // column order as parseCandles expects; it re-sorts ascending.
          const candles = parseCandles(j.data);
          if (candles.length > 0) {
            result = { source: "okx", candles };
            break;
          }
        }
      } catch {
        continue;
      }
    }
  }

  // 3) Binance public market-data mirror.
  if (!result) {
    for (const host of BINANCE_HOSTS) {
      const res = await fetchWithTimeout(
        `${host}/api/v3/klines?symbol=${encodeURIComponent(sym)}&interval=${BINANCE_INTERVAL[interval]}&limit=${limit}`,
        8000,
      );
      if (!res || !res.ok) continue;
      try {
        const arr = (await res.json()) as unknown[];
        if (Array.isArray(arr) && arr.length > 0) {
          const candles = parseCandles(arr as unknown[][]);
          if (candles.length > 0) {
            result = {
              source: host.includes("binance.vision") ? "binance.vision" : "binance",
              candles,
            };
            break;
          }
        }
      } catch {
        continue;
      }
    }
  }

  // Cache successes AND failures (60s) so bursts never hammer upstreams.
  klineCache.set(key, { at: now, data: result });
  if (klineCache.size > 300) {
    for (const [k, v] of klineCache) {
      if (now - v.at > KLINE_TTL_MS * 10) klineCache.delete(k);
    }
  }
  return result;
}

// ====== API ======

export const scannerData = {
  health: async () => ({
    status: "ok",
    version: "2.1.0",
    time: new Date().toISOString(),
  }),

  /** Deep health check used by the dashboard System Monitoring panel. */
  deepHealth: async (): Promise<DeepHealth> => {
    const time = new Date().toISOString();
    const runtime =
      typeof (globalThis as { WebSocketPair?: unknown }).WebSocketPair !== "undefined"
        ? "cloudflare-workers"
        : "node";

    // Supabase check
    const supabase: DeepHealth["checks"]["supabase"] = {
      configured: isSupabaseConfigured(),
      connected: false,
      latency_ms: null,
      error: null,
    };
    if (supabase.configured) {
      const sb = getSupabase();
      const t0 = Date.now();
      try {
        const { error } = await sb!
          .from("signals")
          .select("id", { count: "exact", head: true });
        supabase.latency_ms = Date.now() - t0;
        if (error) {
          supabase.error = error.message;
        } else {
          supabase.connected = true;
        }
      } catch (err) {
        supabase.latency_ms = Date.now() - t0;
        supabase.error = err instanceof Error ? err.message : "unknown error";
      }
    } else {
      supabase.error = "SUPABASE_URL / SUPABASE_SERVICE_KEY not configured on the Worker";
    }

    // Price feed check (BTC is the cheapest probe)
    const probe = await getTicker("BTCUSDT");
    const prices = {
      ok: probe !== null,
      source: probe?.source ?? "none",
      btc_price: probe?.price ?? null,
      error: probe ? null : "All price sources unreachable from this runtime",
    };

    // GitHub token (config presence only; dispatch is validated on use)
    const github = {
      configured: isGithubConfigured(),
      hint: isGithubConfigured()
        ? null
        : "Add GITHUB_TOKEN secret on the Worker (PAT with repo + workflow scopes) to enable Run Scan",
    };

    const status: DeepHealth["status"] =
      supabase.connected && prices.ok ? "ok" : "degraded";

    return {
      status,
      version: "2.1.0",
      time,
      runtime,
      checks: { supabase, prices, github },
    };
  },

  marketOverview: async (): Promise<MarketOverviewData> => {
    const [btc, eth] = await Promise.all([
      getTicker("BTCUSDT"),
      getTicker("ETHUSDT"),
    ]);

    let btcFunding: number | null = null;
    let btcOi: number | null = null;
    let longRatio: number | null = null;
    let shortRatio: number | null = null;

    const sb = getSupabase();
    if (sb) {
      try {
        const { data } = await sb
          .from("derivatives")
          .select("*")
          .ilike("symbol", "BTC%")
          .order("created_at", { ascending: false })
          .limit(1)
          .single();
        if (data) {
          if (typeof data.funding_rate === "number") btcFunding = data.funding_rate;
          if (typeof data.oi_value === "number") btcOi = data.oi_value;
          if (typeof data.long_ratio === "number") longRatio = data.long_ratio;
          if (typeof data.short_ratio === "number") shortRatio = data.short_ratio;
        }
      } catch {
        /* honest nulls */
      }
    }

    return {
      btc_price: btc ? btc.price : null,
      btc_change_24h: btc ? btc.change24h : null,
      eth_price: eth ? eth.price : null,
      eth_change_24h: eth ? eth.change24h : null,
      btc_funding: btcFunding,
      btc_oi: btcOi,
      btc_ls_ratio: { long: longRatio, short: shortRatio },
      price_source: btc?.source ?? eth?.source ?? "none",
      timestamp: new Date().toISOString(),
    };
  },

  coins: async (): Promise<{ coins: CoinListRow[]; count: number }> => {
    const sb = getSupabase();
    if (!sb) {
      return { coins: [], count: 0 };
    }

    // Get the latest signal per symbol
    const { data, error } = await sb
      .from("signals")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);

    if (error || !data) {
      if (error) console.error("[scanner-data] coins query error:", error.message);
      // Fail loudly instead of masking a broken database as an empty list:
      // the route translates thrown errors into a 500, which the scanner UI
      // renders as an honest ErrorState with retry.
      throw new Error(
        error ? `Signals query failed: ${error.message}` : "Signals query returned no data",
      );
    }

    // Dedupe by symbol (keep the latest)
    const seen = new Set<string>();
    const coins: CoinListRow[] = [];
    for (const row of data) {
      const formatted = formatSignalRow(row as Record<string, unknown>);
      if (!seen.has(formatted.symbol)) {
        seen.add(formatted.symbol);
        coins.push(formatted);
      }
    }

    // Merge the scanned universe (coins table, written by the scanner's
    // universe sync) — coins WITHOUT signals appear as watch-only rows with
    // honest null scores. Signal rows always win on conflict.
    try {
      const uniRes = await sb
        .from("coins")
        .select("symbol,name,market_cap,current_price,volume_24h,price_change_24h")
        .order("market_cap", { ascending: false, nullsFirst: false })
        .limit(300);
      const uni = (uniRes.data ?? []) as Record<string, unknown>[];
      const uniMeta = new Map<
        string,
        { name: string | null; market_cap: number | null; uniPrice: number | null; uniChange: number | null; uniVolume: number | null }
      >();
      for (const u of uni) {
        const sym = String(u.symbol ?? "").toUpperCase();
        if (!sym || uniMeta.has(sym)) continue;
        uniMeta.set(sym, {
          name: (u.name as string) ?? null,
          market_cap: optNum(u.market_cap),
          uniPrice: optNum(u.current_price),
          uniChange: optNum(u.price_change_24h),
          uniVolume: optNum(u.volume_24h),
        });
      }
      for (const c of coins) {
        const m = uniMeta.get(c.symbol.toUpperCase());
        if (m) {
          c.name = m.name;
          c.market_cap = m.market_cap;
        }
      }
      for (const [sym, m] of uniMeta) {
        if (seen.has(sym)) continue;
        seen.add(sym);
        coins.push({
          ...EMPTY_SIGNAL_ROW,
          symbol: sym,
          name: m.name,
          market_cap: m.market_cap,
          price: m.uniPrice,
          change_24h: m.uniChange,
          volume_24h: m.uniVolume,
        });
      }
    } catch (uniErr) {
      // Universe table may not be populated yet — signals-only list is fine.
      console.error(
        "[scanner-data] universe merge skipped:",
        uniErr instanceof Error ? uniErr.message : uniErr,
      );
    }

    // Enrich EVERY row from a single batched ticker request (all USDT
    // tickers in one upstream call, cached 60s). Only symbols missing from
    // the batch map fall back to the per-coin chain (rare).
    const map = await getTickerMap();
    let btcChange = map.size > 0 ? (map.get("BTC/USDT")?.change24h ?? null) : null;

    const missing: CoinListRow[] = [];
    for (const c of coins) {
      const t = map.get(c.symbol.toUpperCase());
      if (t) {
        c.price = t.price;
        c.change_24h = t.change24h;
        c.volume_24h = t.quoteVolume;
      } else {
        missing.push(c);
      }
    }
    if (missing.length > 0) {
      await Promise.all(
        missing.map(async (c) => {
          const t = await getTicker(c.symbol).catch(() => null);
          c.price = t?.price ?? null;
          c.change_24h = t?.change24h ?? null;
          c.volume_24h = t?.quoteVolume ?? null;
        }),
      );
    }
    // BTC 24h change for vs_btc — from the batch map, or the per-coin
    // chain when the map itself failed.
    if (btcChange == null) {
      btcChange = (await getTicker("BTCUSDT").catch(() => null))?.change24h ?? null;
    }
    // vs_btc = coin 24h change minus BTC 24h change (percentage points);
    // null when either side is unavailable (honest, never 0).
    for (const c of coins) {
      c.vs_btc =
        c.change_24h != null && btcChange != null ? c.change_24h - btcChange : null;
    }

    return { coins, count: coins.length };
  },

  coinAnalysis: async (symbol: string): Promise<CoinAnalysisData> => {
    const sym = symbol.toUpperCase();
    const fullSymbol = sym.includes("/") ? sym : `${sym}/USDT`;
    const base = sym.split("/")[0];

    const sb = getSupabase();

    const fetchSignalRow = async (): Promise<Record<string, unknown> | null> => {
      if (!sb) return null;
      try {
        const sigRes = await sb
          .from("signals")
          .select("*")
          .or(`symbol.eq.${fullSymbol},symbol.ilike.${base}/%`)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        return (sigRes.data as Record<string, unknown>) ?? null;
      } catch {
        return null;
      }
    };

    const fetchDerivRow = async (): Promise<Record<string, unknown> | null> => {
      if (!sb) return null;
      try {
        const derivRes = await sb
          .from("derivatives")
          .select("*")
          .ilike("symbol", `${base}%`)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        return (derivRes.data as Record<string, unknown>) ?? null;
      } catch {
        return null;
      }
    };

    // Live ticker + DB rows + multi-timeframe klines, all in parallel.
    // 1h -> MACD / VWAP / RSI recompute; 4h -> ADX / ATR / Bollinger;
    // 1d -> daily RSI context. 15m is intentionally skipped to control
    // latency; every kline response is cached 60s, so warm calls are fast.
    const [ticker, k1h, k4h, k1d, row, deriv] = await Promise.all([
      getTicker(fullSymbol),
      fetchKlines(base, "60").catch(() => null),
      fetchKlines(base, "240").catch(() => null),
      fetchKlines(base, "D").catch(() => null),
      fetchSignalRow(),
      fetchDerivRow(),
    ]);
    const price = ticker ? ticker.price : null;

    // ----- Real server-side indicator computation (honest nulls) -----
    const closes1h = k1h ? k1h.candles.map((c) => c.close) : [];
    const closes4h = k4h ? k4h.candles.map((c) => c.close) : [];
    const closes1d = k1d ? k1d.candles.map((c) => c.close) : [];

    const adxVal = k4h ? adxIndicator(k4h.candles, 14) : null;
    const atrVal = k4h ? atrIndicator(k4h.candles, 14) : null;
    const atrPctVal = k4h ? atrPctIndicator(k4h.candles, 14) : null;
    const macdVal = closes1h.length > 0 ? macdIndicator(closes1h, 12, 26, 9) : null;
    const vwapVal = k1h ? vwapIndicator(k1h.candles) : null;
    const bbVal = closes4h.length >= 20 ? bollingerIndicator(closes4h, 20, 2) : null;

    const dbRsi1 = (row?.rsi_1h as number) ?? null;
    const dbRsi4 = (row?.rsi_4h as number) ?? null;
    const rsi1Computed = closes1h.length >= 15 ? rsiIndicator(closes1h, 14) : null;
    const rsi4Computed = closes4h.length >= 15 ? rsiIndicator(closes4h, 14) : null;
    const rsi1dComputed = closes1d.length >= 15 ? rsiIndicator(closes1d, 14) : null;

    // Prefer the scanner's stored RSI; recompute from klines ONLY when the
    // DB value is missing (honest recompute — the provider is disclosed in
    // indicators_source).
    const effRsi1 = dbRsi1 ?? rsi1Computed;
    const effRsi4 = dbRsi4 ?? rsi4Computed;

    const src4 = k4h?.source ?? null;
    const src1 = k1h?.source ?? null;
    const indicators_source = {
      adx: adxVal != null && src4 ? `computed from ${src4} 4h klines` : null,
      atr: atrVal != null && src4 ? `computed from ${src4} 4h klines` : null,
      macd: macdVal != null && src1 ? `computed from ${src1} 1h klines` : null,
      vwap:
        vwapVal != null && src1
          ? `computed from ${src1} 1h klines (UTC session)`
          : null,
      bb: bbVal != null && src4 ? `computed from ${src4} 4h klines` : null,
      rsi_1h:
        dbRsi1 != null
          ? "scanner db"
          : rsi1Computed != null && src1
            ? `computed from ${src1} 1h klines`
            : null,
      rsi_4h:
        dbRsi4 != null
          ? "scanner db"
          : rsi4Computed != null && src4
            ? `computed from ${src4} 4h klines`
            : null,
    };

    const direction = (row?.direction as string) ?? null;
    const confidence = (row?.confidence as number) ?? null;

    // Trend labels derive from the effective RSI values (scanner db when
    // present, otherwise the honest kline recompute). Null stays null.
    const trend = (rsi: number | null): string | null => {
      if (rsi == null || !Number.isFinite(rsi)) return null;
      if (rsi > 55) return "BULLISH";
      if (rsi < 45) return "BEARISH";
      return "NEUTRAL";
    };

    const num = (v: unknown): number | null =>
      typeof v === "number" && Number.isFinite(v) ? v : null;

    return {
      symbol: fullSymbol,
      price,
      price_source: ticker?.source ?? "none",
      rsi_1h: effRsi1,
      rsi_4h: effRsi4,
      // Computed from live 4h klines (null when the kline provider is
      // unreachable — never fabricated).
      adx: adxVal,
      atr: atrVal,
      atr_pct: atrPctVal,
      trend_1h: trend(effRsi1),
      trend_4h: trend(effRsi4),
      // Additive computed indicators; macd carries both the {value,signal,hist}
      // shape and the legacy {macd,signal,histogram} aliases the coin page reads.
      macd: macdVal
        ? {
            value: macdVal.value,
            signal: macdVal.signal,
            hist: macdVal.hist,
            macd: macdVal.value,
            histogram: macdVal.hist,
          }
        : null,
      vwap: vwapVal,
      bb: bbVal,
      rsi_1d: rsi1dComputed,
      trend_1d: trend(rsi1dComputed),
      indicators_source,
      smc: {
        direction: direction ? direction.toUpperCase() : null,
        score: num(confidence) === null ? null : Math.round((confidence as number) * 100),
        structure: null,
      },
      derivatives: {
        oi: num(deriv?.oi_value),
        oi_change: num(deriv?.oi_change_pct),
        funding: num(deriv?.funding_rate),
        long_ratio: num(deriv?.long_ratio),
        short_ratio: num(deriv?.short_ratio),
        liquidations_long: num(deriv?.long_liquidations),
        liquidations_short: num(deriv?.short_liquidations),
      },
      last_signal_at: row ? toIso(row.created_at) : null,
      timestamp: new Date().toISOString(),
    };
  },

  signals: async (
    limit = 20,
    status: "ACTIVE" | "SETTLED" | "EXPIRED" | "ALL" = "ALL",
  ): Promise<SignalRow[]> => {
    const sb = getSupabase();
    if (!sb) return [];

    let query = sb
      .from("signals")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(clampLimit(limit, 20));
    if (status !== "ALL") {
      query = query.eq("status", status);
    }
    const { data, error } = await query;

    if (error || !data) {
      if (error) console.error("[scanner-data] signals query error:", error.message);
      return [];
    }
    return data.map((row) => formatSignalRow(row as Record<string, unknown>));
  },

  activeSignals: async (limit = 500): Promise<SignalRow[]> => {
    const sb = getSupabase();
    if (!sb) return [];

    // Bounded by default (500) — the active set previously grew unbounded.
    const { data, error } = await sb
      .from("signals")
      .select("*")
      .eq("status", "ACTIVE")
      .order("created_at", { ascending: false })
      .limit(clampLimit(limit, 500));

    if (error || !data) {
      if (error) console.error("[scanner-data] activeSignals query error:", error.message);
      return [];
    }
    return data.map((row) => formatSignalRow(row as Record<string, unknown>));
  },

  signalBySymbol: async (symbol: string): Promise<SignalRow | null> => {
    const sb = getSupabase();
    if (!sb) return null;

    const sym = symbol.toUpperCase();
    const { data } = await sb
      .from("signals")
      .select("*")
      .eq("symbol", sym)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!data) return null;
    return formatSignalRow(data as Record<string, unknown>);
  },

  news: async (limit = 20): Promise<NewsRow[]> => {
    const sb = getSupabase();
    if (!sb) return [];

    // Clamped here too — the /news route passes the raw query param through.
    const { data, error } = await sb
      .from("news")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(clampLimit(limit, 20, 200));

    if (error || !data) {
      if (error) console.error("[scanner-data] news query error:", error.message);
      return [];
    }
    return data.map((row) => formatNewsRow(row as Record<string, unknown>));
  },

  performance: async (): Promise<PerformanceData> => {
    const empty: PerformanceData = {
      total_signals: 0,
      wins: 0,
      losses: 0,
      win_rate: 0,
      avg_win: 0,
      avg_loss: 0,
      profit_factor: 0,
      max_drawdown: 0,
      settled_count: 0,
      open_count: 0,
      expired_count: 0,
      ambiguous_count: 0,
    };

    const sb = getSupabase();
    if (!sb) return empty;

    // Read defensively: the settlement engine writes result/status/return_pct/
    // settled_at; we do not assume any other column exists, so select * and
    // filter in-process instead of a narrow select list that could error on
    // a schema mismatch.
    const { data, error } = await sb.from("signals").select("*");

    if (error || !data) {
      if (error) console.error("[scanner-data] performance query error:", error.message);
      return empty;
    }

    const num = (v: unknown): number | null =>
      typeof v === "number" && Number.isFinite(v) ? v : null;

    // Only SETTLED rows enter the win/loss math. AMBIGUOUS results are
    // excluded from wins/losses; EXPIRED rows never enter the win-rate
    // denominator (counted separately below).
    const settledRows = data.filter((d) => d.status === "SETTLED");
    const winRows = settledRows.filter((d) => d.result === "WIN");
    const lossRows = settledRows.filter((d) => d.result === "LOSS");
    const ambiguousCount = settledRows.filter((d) => d.result === "AMBIGUOUS").length;

    const decided = winRows.length + lossRows.length;
    const winRate = decided > 0 ? winRows.length / decided : 0;

    const winReturns = winRows
      .map((d) => num(d.return_pct))
      .filter((v): v is number => v != null);
    const lossReturns = lossRows
      .map((d) => num(d.return_pct))
      .filter((v): v is number => v != null);
    const avgWin =
      winReturns.length > 0
        ? winReturns.reduce((a, b) => a + b, 0) / winReturns.length
        : 0;
    // LOSS return_pct values are negative — keep the historical negative sign.
    const avgLoss =
      lossReturns.length > 0
        ? lossReturns.reduce((a, b) => a + b, 0) / lossReturns.length
        : 0;

    // Profit factor: gross profit / |gross loss| over decided returns;
    // 0 unless both sides exist.
    const decidedReturns = [...winReturns, ...lossReturns];
    const posSum = decidedReturns.filter((v) => v > 0).reduce((a, b) => a + b, 0);
    const negSum = decidedReturns.filter((v) => v < 0).reduce((a, b) => a + b, 0);
    const profitFactor = posSum > 0 && negSum < 0 ? posSum / Math.abs(negSum) : 0;

    // Max drawdown: cumulative equity curve (percentage points) built from
    // the settled return_pct sequence ordered by settled_at (fallback
    // created_at); maxDD = max(running peak - equity), 0 when never negative.
    const tsOf = (d: Record<string, unknown>): number => {
      const s = Date.parse(typeof d.settled_at === "string" ? d.settled_at : "");
      if (Number.isFinite(s)) return s;
      const c = Date.parse(typeof d.created_at === "string" ? d.created_at : "");
      return Number.isFinite(c) ? c : 0;
    };
    const timeline = [...winRows, ...lossRows]
      .sort((a, b) => tsOf(a as Record<string, unknown>) - tsOf(b as Record<string, unknown>));
    let equity = 0;
    let peak = 0;
    let maxDrawdown = 0;
    for (const d of timeline) {
      equity += num((d as Record<string, unknown>).return_pct) ?? 0;
      if (equity > peak) peak = equity;
      const dd = peak - equity;
      if (dd > maxDrawdown) maxDrawdown = dd;
    }

    // total_signals keeps its UI meaning ("Based on N settled signals").
    const settledCount = settledRows.length;
    return {
      total_signals: settledCount,
      wins: winRows.length,
      losses: lossRows.length,
      win_rate: winRate,
      avg_win: avgWin,
      avg_loss: avgLoss,
      profit_factor: profitFactor,
      max_drawdown: maxDrawdown > 0 ? maxDrawdown : 0,
      settled_count: settledCount,
      open_count: data.filter((d) => d.status === "ACTIVE").length,
      expired_count: data.filter((d) => d.status === "EXPIRED").length,
      ambiguous_count: ambiguousCount,
    };
  },
};
