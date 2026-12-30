// ====== Platform data layer: Watchlist, Agents console, scan logs ======
// Reuses the shared Supabase client from scanner-data and the Worker's
// GITHUB_TOKEN for real GitHub Actions introspection. No synthetic data —
// missing information is returned as null/absent and surfaced honestly.

import { getSupabase, isGithubConfigured, isSupabaseConfigured } from "@/lib/scanner-data";
import { getTickerMap, type TickerEntry } from "@/lib/scanner-data";

const GITHUB_REPO = process.env.GITHUB_REPO?.trim() || "karo7050/marketplus";

// ---- Types ----

export interface WatchlistEntry {
  id: number;
  symbol: string;
  direction: string; // LONG | SHORT | WATCH
  entry_price: number | null;
  stop_loss: number | null;
  status: string | null;
  added_at: string;
  last_update: string | null;
  // Live enrichment (honest null when the ticker is unavailable):
  price?: number | null;
  change_24h?: number | null;
}

export interface AgentRun {
  id: number;
  name: string;
  status: string; // queued | in_progress | completed
  conclusion: string | null; // success | failure | cancelled | null
  started_at: string | null;
  updated_at: string | null;
  duration_sec: number | null;
  url: string;
}

export interface ScanLogRow {
  id: number;
  run_id: string | null;
  started_at: string | null;
  finished_at: string | null;
  total_coins: number | null;
  longs: number | null;
  shorts: number | null;
  status: string | null;
  error: string | null;
}

export interface AgentStatus {
  agents: {
    key: string;
    label: string;
    description: string;
    workflow_path: string | null;
    runs: AgentRun[];
    last_run: AgentRun | null;
    success_rate: number | null; // over the fetched runs, null without data
  }[];
  scan_logs: ScanLogRow[];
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

// ---- GitHub helpers ----

function ghHeaders(): HeadersInit {
  return {
    Authorization: `Bearer ${process.env.GITHUB_TOKEN?.trim()}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "MarketPlus-Dashboard/3.0",
  };
}

async function ghJson<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`https://api.github.com${path}`, {
      headers: ghHeaders(),
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

interface GhRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  // GitHub's list-runs response names this field run_started_at.
  run_started_at?: string | null;
  started_at?: string | null;
  updated_at: string | null;
  path: string;
  html_url: string;
  run_attempt?: number;
}

function toAgentRun(r: GhRun): AgentRun {
  const started = r.run_started_at ?? r.started_at ?? null;
  const duration =
    started && r.updated_at
      ? Math.round(
          (new Date(r.updated_at).getTime() - new Date(started).getTime()) / 1000,
        )
      : null;
  return {
    id: r.id,
    name: r.name,
    status: r.status,
    conclusion: r.conclusion,
    started_at: started,
    updated_at: r.updated_at,
    duration_sec: duration,
    url: r.html_url,
  };
}

/**
 * The monitor agent writes last_update as naive Tehran local time
 * ("2026-12-27 18:06:41", fixed UTC+03:30 — Iran has no DST). Normalize it
 * to a real UTC ISO string so the browser renders it correctly.
 */
function normalizeMonitorTime(s: string | null): string | null {
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
    const iso = new Date(`${s.replace(" ", "T")}+03:30`).toISOString();
    return Number.isNaN(new Date(iso).getTime()) ? s : iso;
  }
  return s;
}

const AGENT_DEFS = [
  {
    key: "scanner",
    label: "Scanner Agent",
    description: "Full market scan: universe → indicators → brain review → Supabase + Telegram",
    workflow_path: ".github/workflows/crypto-scanner.yml",
  },
  {
    key: "monitor",
    label: "Monitor Agent",
    description: "Hourly watchlist tracking + signal settlement + news translation backfill",
    workflow_path: ".github/workflows/hourly-monitor.yml",
  },
  {
    key: "deploy",
    label: "Deploy Agent",
    description: "Builds and deploys the dashboard to Cloudflare Workers on every push",
    workflow_path: ".github/workflows/deploy-cloudflare.yml",
  },
] as const;

// ---- Agents status ----

export async function agentsStatus(): Promise<AgentStatus> {
  const time = new Date().toISOString();
  const sb = getSupabase();

  // 1) GitHub runs (real Actions introspection)
  const ghRuns = isGithubConfigured()
    ? ((await ghJson<{ workflow_runs: GhRun[] }>(
        `/repos/${GITHUB_REPO}/actions/runs?per_page=40`,
      ))?.workflow_runs ?? [])
    : [];

  const agents = AGENT_DEFS.map((def) => {
    const runs = ghRuns
      .filter((r) => r.path === def.workflow_path)
      .slice(0, 8)
      .map(toAgentRun);
    const finished = runs.filter((r) => r.conclusion);
    const ok = finished.filter((r) => r.conclusion === "success").length;
    return {
      key: def.key,
      label: def.label,
      description: def.description,
      workflow_path: def.workflow_path,
      runs,
      last_run: runs[0] ?? null,
      success_rate: finished.length > 0 ? ok / finished.length : null,
    };
  });

  // 2) scan_log rows (scanner's own record of each run)
  let scanLogs: ScanLogRow[] = [];
  if (sb) {
    try {
      const { data } = await sb
        .from("scan_log")
        .select("id,run_id,started_at,finished_at,total_coins,longs,shorts,status,error")
        .order("started_at", { ascending: false })
        .limit(10);
      scanLogs = ((data ?? []) as Record<string, unknown>[]).map((r) => ({
        id: Number(r.id ?? 0),
        run_id: (r.run_id as string) ?? null,
        started_at: (r.started_at as string) ?? null,
        finished_at: (r.finished_at as string) ?? null,
        total_coins: typeof r.total_coins === "number" ? r.total_coins : null,
        longs: typeof r.longs === "number" ? r.longs : null,
        shorts: typeof r.shorts === "number" ? r.shorts : null,
        status: (r.status as string) ?? null,
        error: (r.error as string) ?? null,
      }));
    } catch {
      scanLogs = [];
    }
  }

  // 3) Monitor agent's watchlist state (committed by the hourly workflow)
  const rawState = isGithubConfigured()
    ? await ghJson<{ content?: string; encoding?: string }>(
        `/repos/${GITHUB_REPO}/contents/download/crypto_scanner/watchlist_state.json?ref=main`,
      )
    : null;
  let monitorWatchlist: AgentStatus["monitor_watchlist"] = {
    available: false,
    coins: [],
  };
  if (rawState?.content && rawState.encoding === "base64") {
    try {
      const json = JSON.parse(
        Buffer.from(rawState.content, "base64").toString("utf-8"),
      ) as {
        coins?: Record<
          string,
          {
            symbol?: string;
            direction?: string;
            status?: string;
            entry_price?: number;
            stop_loss?: number;
            current_price?: number;
            last_update?: string;
          }
        >;
      };
      const coins = Object.values(json.coins ?? {}).map((c) => ({
        symbol: c.symbol ?? "",
        direction: c.direction ?? "WATCH",
        status: c.status ?? "",
        entry_price: typeof c.entry_price === "number" ? c.entry_price : null,
        stop_loss: typeof c.stop_loss === "number" ? c.stop_loss : null,
        current_price: typeof c.current_price === "number" ? c.current_price : null,
        last_update: normalizeMonitorTime(c.last_update ?? null),
      }));
      monitorWatchlist = { available: true, coins };
    } catch (err) {
      monitorWatchlist = {
        available: false,
        coins: [],
        error: err instanceof Error ? err.message : "Failed to parse watchlist state",
      };
    }
  } else if (!isGithubConfigured()) {
    monitorWatchlist = {
      available: false,
      coins: [],
      error: "GITHUB_TOKEN not configured on the Worker",
    };
  }

  // 4) News agent activity: items ingested in the last 24h
  let newsCount: number | null = null;
  if (sb) {
    try {
      const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const { count } = await sb
        .from("news")
        .select("id", { count: "exact", head: true })
        .gte("created_at", since);
      newsCount = typeof count === "number" ? count : null;
    } catch {
      newsCount = null;
    }
  }

  return {
    agents,
    scan_logs: scanLogs,
    monitor_watchlist: monitorWatchlist,
    news_count_24h: newsCount,
    github_configured: isGithubConfigured(),
    supabase_configured: isSupabaseConfigured(),
    time,
  };
}

// ---- User watchlist CRUD (Supabase `watchlist` table) ----

// Per-user scoping activates gracefully once migration 0005 adds the
// `user_id` column. Until then the list behaves exactly as before (shared),
// so nothing breaks and no data is lost.
let userColCache: boolean | undefined;
async function watchlistHasUserColumn(
  sb: ReturnType<typeof getSupabase>,
): Promise<boolean> {
  if (!sb) return false;
  if (userColCache !== undefined) return userColCache;
  const { error } = await sb.from("watchlist").select("id,user_id").limit(1);
  userColCache = !error;
  return userColCache;
}

export async function listWatchlist(
  userId?: string | null,
): Promise<{
  entries: WatchlistEntry[];
  count: number;
}> {
  const sb = getSupabase();
  if (!sb) return { entries: [], count: 0 };

  const scoped = Boolean(userId) && (await watchlistHasUserColumn(sb));
  let query = sb.from("watchlist").select("*").order("added_at", {
    ascending: false,
  });
  if (scoped) {
    query = query.eq("user_id", userId as string);
  } else if (userColCache) {
    // SECURITY: the Worker talks to Supabase with the service key (RLS
    // bypassed), so an anonymous caller must NEVER see users' personal
    // rows — restrict the list to the shared scope only.
    query = query.is("user_id", null);
  }
  const { data, error } = await query.limit(200);
  if (error || !data) {
    if (error) console.error("[platform] watchlist query error:", error.message);
    // Fail loudly instead of masking a broken database as an empty list —
    // the route translates thrown errors into a 500 with a real message,
    // which the UI renders as an honest error state (not "watchlist empty").
    throw new Error(
      error ? `Watchlist query failed: ${error.message}` : "Watchlist query returned no data",
    );
  }

  const map: Map<string, TickerEntry> = await getTickerMap();
  const entries: WatchlistEntry[] = (data as Record<string, unknown>[]).map((r) => {
    const symbol = String(r.symbol ?? "").toUpperCase();
    const t = map.get(symbol.includes("/") ? symbol : `${symbol}/USDT`);
    return {
      id: Number(r.id ?? 0),
      symbol,
      direction: String(r.direction ?? "WATCH"),
      entry_price: typeof r.entry_price === "number" ? r.entry_price : null,
      stop_loss: typeof r.stop_loss === "number" ? r.stop_loss : null,
      status: (r.status as string) ?? null,
      added_at: (r.added_at as string) ?? "",
      last_update: (r.last_update as string) ?? null,
      price: t?.price ?? null,
      change_24h: t?.change24h ?? null,
    };
  });
  return { entries, count: entries.length };
}

export interface WatchlistInput {
  symbol: string;
  direction?: string; // LONG | SHORT | WATCH (default WATCH)
  entry_price?: number | null;
  stop_loss?: number | null;
}

export async function addWatchlist(
  input: WatchlistInput,
  userId?: string | null,
): Promise<{ ok: boolean; error?: string; entry?: WatchlistEntry }> {
  const sb = getSupabase();
  if (!sb) return { ok: false, error: "Supabase not configured" };
  const scoped = Boolean(userId) && (await watchlistHasUserColumn(sb));

  // Hard cap: a public, unauthenticated write endpoint must not be able to
  // flood the table. 60 tracked coins is far beyond any real use.
  // (Per-user scope counts that user's rows; otherwise the shared table.)
  try {
    let countQuery = sb
      .from("watchlist")
      .select("id", { count: "exact", head: true });
    if (scoped) {
      countQuery = countQuery.eq("user_id", userId as string);
    } else if (userColCache) {
      countQuery = countQuery.is("user_id", null);
    }
    const { count } = await countQuery;
    if (typeof count === "number" && count >= 60) {
      return {
        ok: false,
        error: "Watchlist is full (60 coins max) — remove one first",
      };
    }
  } catch {
    /* count probe is best-effort; the write below is still validated */
  }

  const symbol = input.symbol.trim().toUpperCase().split("/")[0];
  if (!symbol || !/^[A-Z0-9]{1,15}$/.test(symbol)) {
    return { ok: false, error: "Invalid symbol" };
  }
  // Reject symbols that do not exist on the exchange (when the ticker map
  // is reachable). Honest failure — no junk rows in a public table.
  try {
    const map = await getTickerMap();
    if (map.size > 0 && !map.has(`${symbol}/USDT`)) {
      return { ok: false, error: `${symbol} is not a tradable USDT pair` };
    }
  } catch {
    /* ticker unavailable — fall back to format validation only */
  }
  const direction = (input.direction || "WATCH").toUpperCase();
  if (!["LONG", "SHORT", "WATCH"].includes(direction)) {
    return { ok: false, error: "direction must be LONG | SHORT | WATCH" };
  }
  // Prices must be real finite positive numbers (JSON can carry Infinity
  // via 1e999 and NaN-ish junk from hand-crafted requests).
  const numOrNull = (v: number | null | undefined): number | null => {
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
    return v;
  };
  const entryPrice = numOrNull(input.entry_price);
  const stopLoss = numOrNull(input.stop_loss);

  const now = new Date().toISOString();
  const row: Record<string, unknown> = {
    symbol: `${symbol}/USDT`,
    direction,
    entry_price: entryPrice,
    stop_loss: stopLoss,
    status: "WATCHING",
    added_at: now,
    last_update: now,
  };
  if (scoped) row.user_id = userId;

  // Keep one row per symbol PER SCOPE (update in place when it exists).
  // Without scoping the lookup must stay symbol-only (shared-list behavior).
  try {
    let existingQuery = sb.from("watchlist").select("id").eq("symbol", row.symbol);
    if (scoped) {
      existingQuery = existingQuery.eq("user_id", userId as string);
    } else if (userColCache) {
      // SECURITY: never let an anonymous upsert match/overwrite a user's
      // personal row — match shared rows only.
      existingQuery = existingQuery.is("user_id", null);
    }
    const { data: existing } = await existingQuery.maybeSingle();
    if (existing?.id) {
      const { error: updErr } = await sb
        .from("watchlist")
        .update(row)
        .eq("id", existing.id);
      if (updErr) return { ok: false, error: updErr.message };
    } else {
      const { error: insErr } = await sb.from("watchlist").insert(row);
      if (insErr) return { ok: false, error: insErr.message };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Watchlist write failed",
    };
  }
}

export async function removeWatchlist(
  id: number,
  userId?: string | null,
): Promise<{ ok: boolean; error?: string }> {
  const sb = getSupabase();
  if (!sb) return { ok: false, error: "Supabase not configured" };
  const scoped = Boolean(userId) && (await watchlistHasUserColumn(sb));
  // When scoped, a user may only delete their OWN row — the filter makes
  // foreign rows untouchable even with a guessed id. When anonymous, the
  // delete is restricted to SHARED rows (user_id IS NULL) so a guessed id
  // can never remove a user's personal entry (service key bypasses RLS).
  let delQuery = sb.from("watchlist").delete().eq("id", id);
  if (scoped) {
    delQuery = delQuery.eq("user_id", userId as string);
  } else if (userColCache) {
    delQuery = delQuery.is("user_id", null);
  }
  const { error } = await delQuery;
  return error ? { ok: false, error: error.message } : { ok: true };
}

// ====== Agent Intelligence (P5) — reads agent_runs (migration 0012) ======

export interface AgentIntelligenceRow {
  id: number;
  run_id: string | null;
  symbol: string | null;
  direction: string | null;
  created_at: string | null;
  config_signature: string | null;
  market_regime: string | null;
  final_decision: string | null; // EARLY | CONFIRMED_BREAKOUT | RETEST_ENTRY | WATCHLIST | ACCUMULATION | NO_TRADE | REVIEW
  final_rating: string | null; // A..E | REVIEW
  evidence_score: number | null;
  confidence: number | null;
  status: string | null; // PENDING | SETTLED | REVIEW
  entry_price: number | null;
  resolved_at: string | null;
  holding_days: number | null;
  outcome_raw_return_pct: number | null;
  outcome_btc_return_pct: number | null;
  outcome_alpha_pct: number | null;
  memory_note: string | null;
}

export interface AgentIntelligence {
  available: boolean; // false when the table/migration is absent — surfaced honestly
  rows: AgentIntelligenceRow[];
}

export async function fetchAgentIntelligence(limit = 50): Promise<AgentIntelligence> {
  const sb = getSupabase();
  if (!sb) return { available: false, rows: [] };
  try {
    const { data, error } = await sb
      .from("agent_runs")
      .select(
        "id,run_id,symbol,direction,created_at,config_signature,market_regime," +
          "final_decision,final_rating,evidence_score,confidence,status,entry_price," +
          "resolved_at,holding_days,outcome_raw_return_pct,outcome_btc_return_pct," +
          "outcome_alpha_pct,memory_note",
      )
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) {
      // 42P01 / "Could not find the table" → migration 0012 not applied yet
      console.warn("[platform-data] agent_runs read failed:", error.message);
      return { available: false, rows: [] };
    }
    return { available: true, rows: (data ?? []) as unknown as AgentIntelligenceRow[] };
  } catch (err) {
    console.warn("[platform-data] agent_runs read threw:", err);
    return { available: false, rows: [] };
  }
}
