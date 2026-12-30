// ====== API client for the Crypto Intelligence Dashboard ======
// All requests go to Next.js API routes under /api/v1/* (server-side).

import type {
  CoinsResponse,
  CoinAnalysis,
  SignalsResponse,
  NewsResponse,
  PerformanceStats,
  ScanResult,
  MarketOverview,
} from "@/types";
import { getSupabaseClient } from "@/lib/auth-client";

const API_PREFIX = "/api/v1";

class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

interface KlinesResponse {
  symbol: string;
  interval: string;
  source: string | null;
  candles: {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }[];
  count: number;
}

export interface WatchlistEntry {
  id: number;
  symbol: string;
  direction: string;
  entry_price: number | null;
  stop_loss: number | null;
  status: string | null;
  added_at: string;
  last_update: string | null;
  price?: number | null;
  change_24h?: number | null;
}

export interface AgentRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  updated_at: string | null;
  duration_sec: number | null;
  url: string;
}

export interface AgentIntelligenceRow {
  id: number;
  run_id: string | null;
  symbol: string | null;
  direction: string | null;
  created_at: string | null;
  config_signature: string | null;
  market_regime: string | null;
  final_decision: string | null;
  final_rating: string | null;
  evidence_score: number | null;
  confidence: number | null;
  status: string | null;
  entry_price: number | null;
  resolved_at: string | null;
  holding_days: number | null;
  outcome_raw_return_pct: number | null;
  outcome_btc_return_pct: number | null;
  outcome_alpha_pct: number | null;
  memory_note: string | null;
}

export interface AgentIntelligence {
  available: boolean;
  rows: AgentIntelligenceRow[];
}

export interface AgentStatus {
  agents: {
    key: string;
    label: string;
    description: string;
    workflow_path: string | null;
    runs: AgentRun[];
    last_run: AgentRun | null;
    success_rate: number | null;
  }[];
  scan_logs: {
    id: number;
    run_id: string | null;
    started_at: string | null;
    finished_at: string | null;
    total_coins: number | null;
    longs: number | null;
    shorts: number | null;
    status: string | null;
    error: string | null;
  }[];
  monitor_watchlist: {
    available: boolean;
    coins: {
      symbol: string;
      direction: string;
      status: string;
      entry_price: number | null;
      stop_loss: number | null;
      current_price: number | null;
      last_update: string | null;
    }[];
    error?: string;
  };
  news_count_24h: number | null;
  github_configured: boolean;
  supabase_configured: boolean;
  time: string;
}

/** Build a relative URL handled by Next.js API routes. */
function apiUrl(path: string): string {
  return `${API_PREFIX}${path}`;
}

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers || {}),
      },
      cache: "no-store",
    });
  } catch (err) {
    throw new ApiError(
      err instanceof Error ? err.message : "Network request failed",
      0,
    );
  }

  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      // Backend error payloads may use any of these fields:
      // detail (legacy), error (scan/run, health), message, hint (guidance)
      const msg =
        data?.detail || data?.error || data?.message || detail;
      detail = data?.hint ? `${msg} — ${data.hint}` : msg;
    } catch {
      /* ignore */
    }
    throw new ApiError(detail, res.status);
  }

  return (await res.json()) as T;
}

/** Supabase access token header when the visitor is signed in (RLS-safe). */
async function authHeaders(): Promise<Record<string, string>> {
  try {
    const sb = await getSupabaseClient();
    if (!sb) return {};
    const { data } = await sb.auth.getSession();
    const token = data.session?.access_token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

// ---- Endpoints ----

export interface HealthCheck {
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

/** Status filter accepted by GET /api/v1/signals?status= */
export type SignalStatus = "ACTIVE" | "SETTLED" | "EXPIRED" | "ALL";

export const api = {
  health: () => fetchJson<HealthCheck>("/health"),

  marketOverview: () => fetchJson<MarketOverview>("/market/overview"),

  coins: () => fetchJson<CoinsResponse>("/market/coins"),

  coinAnalysis: (symbol: string) =>
    fetchJson<CoinAnalysis>(`/coins/${encodeURIComponent(symbol)}/analysis`),

  signals: (limit = 20, status?: SignalStatus) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (status) params.set("status", status);
    return fetchJson<SignalsResponse>(`/signals?${params.toString()}`);
  },

  activeSignals: (limit?: number) =>
    limit != null
      ? fetchJson<SignalsResponse>(`/signals/active?limit=${limit}`)
      : fetchJson<SignalsResponse>("/signals/active"),

  news: (limit = 20) => fetchJson<NewsResponse>(`/news?limit=${limit}`),

  /** Real OHLCV candles for the interactive chart (15m/1h/4h/1d/1w). */
  klines: (symbol: string, interval: "15" | "60" | "240" | "D" | "W", limit = 200) =>
    fetchJson<KlinesResponse>(
      `/market/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`,
    ),

  // ---- Watchlist (Supabase-backed; personal scope when signed in) ----
  watchlist: async () =>
    fetchJson<{ entries: WatchlistEntry[]; count: number }>("/watchlist", {
      headers: await authHeaders(),
    }),
  addWatch: async (input: {
    symbol: string;
    direction?: "LONG" | "SHORT" | "WATCH";
    entry_price?: number | null;
    stop_loss?: number | null;
  }) =>
    fetchJson<{ ok: boolean; error?: string }>("/watchlist", {
      method: "POST",
      body: JSON.stringify(input),
      headers: await authHeaders(),
    }),
  removeWatch: async (id: number) =>
    fetchJson<{ ok: boolean; error?: string }>(
      `/watchlist?id=${id}`,
      {
        method: "DELETE",
        headers: await authHeaders(),
      },
    ),

  // ---- Agents console ----
  agentsStatus: () => fetchJson<AgentStatus>("/agents/status"),

  // ---- Agent Intelligence (P5 — deterministic six-agent pipeline) ----
  agentIntelligence: () => fetchJson<AgentIntelligence>("/agents/runs"),

  performance: () => fetchJson<PerformanceStats>("/performance"),

  runScan: () =>
    fetchJson<ScanResult>("/scan/run", { method: "POST" }),
};

export { ApiError };

/**
 * Construct a relative WebSocket URL for live price updates.
 * Falls back gracefully to polling if the connection fails.
 */
export function buildMarketWsUrl(): string {
  if (typeof window === "undefined") return "";
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws/market`;
};
