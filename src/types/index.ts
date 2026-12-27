// ====== Shared TypeScript types for Crypto Intelligence Dashboard ======

export interface MarketOverview {
  btc_price: number | null;
  btc_change_24h: number | null;
  eth_price: number | null;
  eth_change_24h: number | null;
  btc_funding: number | null;
  btc_oi: number | null;
  btc_ls_ratio: {
    long: number | null;
    short: number | null;
  };
  price_source?: string;
  timestamp?: string;
}

export interface CoinRow {
  symbol: string;
  direction: string; // "LONG" | "SHORT" | "NEUTRAL"
  entry_price: number | null;
  stop_loss: number | null;
  target_1: number | null;
  target_2: number | null;
  target_3: number | null;
  risk_reward: number | null;
  confidence: number | null;
  signal_strength: string | null;
  rsi_1h: number | null;
  rsi_4h: number | null;
  status: string;
  created_at: string;
  // Optional enriched fields that may be returned by the backend
  price?: number | null;
  change_24h?: number | null;
  volume_24h?: number | null;
  /** 24h coin change minus BTC 24h change (percentage points); null when either side is unavailable. */
  vs_btc?: number | null;
  /** Coin display name (from the scanner universe sync). */
  name?: string | null;
  /** Market cap in USD (from the scanner universe sync). */
  market_cap?: number | null;
  // Optional per-signal metrics (may be absent until the metrics migration lands)
  adx?: number | null;
  atr?: number | null;
  atr_pct?: number | null;
  rvol?: number | null;
  oi_change_pct?: number | null;
  funding_rate?: number | null;
  liquidity_usd?: number | null;
  breakout_flag?: boolean | null;
  market_regime?: string | null;
  long_score?: number | null;
  short_score?: number | null;
}

export interface CoinsResponse {
  coins: CoinRow[];
  count: number;
}

export interface DerivativesData {
  oi: number | null;
  oi_change: number | null;
  funding: number | null;
  long_ratio: number | null;
  short_ratio: number | null;
  liquidations_long: number | null;
  liquidations_short: number | null;
}

export interface SmcData {
  direction: string | null;
  score: number | null;
  bos?: string | null;
  choch?: string | null;
  structure?: string | null;
}

export interface CoinAnalysis {
  symbol: string;
  price: number | null;
  price_source?: string;
  rsi_1h: number | null;
  rsi_4h: number | null;
  adx: number | null;
  atr: number | null;
  atr_pct?: number | null;
  trend_1h: string | null;
  trend_4h: string | null;
  /**
   * MACD(12,26,9) computed from 1h klines. Carries the canonical
   * {value, signal, hist} shape plus the legacy {macd, histogram} aliases
   * the coin detail page reads. Null when computation was not possible.
   */
  macd?: {
    value: number;
    signal: number;
    hist: number;
    macd: number;
    histogram: number;
  } | null;
  /** Session VWAP from 1h klines (UTC day anchor); null when unavailable. */
  vwap?: number | null;
  /** Bollinger bands (20, 2) from 4h klines; null when unavailable. */
  bb?: { upper: number; mid: number; lower: number } | null;
  /** Daily RSI context computed from 1d klines. */
  rsi_1d?: number | null;
  trend_1d?: string | null;
  /** Provenance of each computed indicator; null = not available. */
  indicators_source?: {
    adx: string | null;
    atr: string | null;
    macd: string | null;
    vwap: string | null;
    bb: string | null;
    rsi_1h: string | null;
    rsi_4h: string | null;
  } | null;
  smc: SmcData;
  derivatives: DerivativesData;
  last_signal_at?: string | null;
  timestamp?: string;
}

export interface Signal {
  id?: number;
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
  reasons_pro: string | string[] | null;
  reasons_con: string | string[] | null;
  brain_reasoning: string | null;
  status: string;
  result?: string | null;
  return_pct?: number | null;
  created_at: string;
  settled_at?: string | null;
  // Optional per-signal metrics (may be absent until the metrics migration lands)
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

export interface SignalsResponse {
  signals: Signal[];
  count: number;
}

export interface NewsItem {
  id?: number;
  title: string;
  title_fa: string | null;
  source: string | null;
  link: string | null;
  direction: string | null; // "bullish" | "bearish" | "neutral"
  impact: string | null; // "HIGH" | "MEDIUM" | "LOW"
  sentiment: string | null;
  keywords: string | string[] | null;
  published_at: string | null;
  created_at: string;
}

export interface NewsResponse {
  news: NewsItem[];
  count: number;
}

export interface PerformanceStats {
  total_signals: number;
  wins: number;
  losses: number;
  win_rate: number;
  avg_win: number;
  avg_loss: number;
  profit_factor: number;
  max_drawdown?: number;
  // Additive settlement-aware counters
  settled_count?: number;
  open_count?: number;
  expired_count?: number;
  ambiguous_count?: number;
}

export interface ScanResult {
  status: string;
  total: number;
  longs: number;
  shorts: number;
  active?: number;
  message?: string;
  error?: string;
  hint?: string;
  workflow_url?: string;
}

export interface LivePriceMessage {
  btc: number;
  eth: number;
  timestamp?: string;
}

export type Direction = "LONG" | "SHORT" | "NEUTRAL";

export const isLong = (d?: string | null) =>
  !!d && d.toUpperCase() === "LONG";

export const isShort = (d?: string | null) =>
  !!d && d.toUpperCase() === "SHORT";
