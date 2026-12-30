"use client";

// ====== System Monitoring ======
//
// Every metric here is REAL and backed by a live API:
//   - /api/v1/health        -> API version/runtime, Supabase connection +
//                              latency, price-feed probe (incl. BTC price),
//                              GitHub token presence
//   - /api/v1/agents/status -> agent fleet (last run conclusion, success
//                              rate), last scanner run + its error, news
//                              ingested in the last 24h
// The former "Last Update" card (which just showed the per-request
// timestamp of the overview payload — i.e. always "now") was replaced by
// the last scanner run's real finish time. Full fleet details live on the
// /agents page; this panel summarizes and links there.

import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Activity,
  Clock,
  Database,
  Github,
  LineChart,
  Newspaper,
  RefreshCw,
  Server,
  Bot,
} from "lucide-react";
import { api, ApiError, type HealthCheck, type AgentStatus } from "@/lib/api";
import { formatDateTime, timeAgo } from "@/lib/format";
import { ErrorState } from "@/components/common/states";

type SystemStatus = "ok" | "warn" | "error";

interface StatusCardData {
  key: string;
  label: string;
  icon: typeof Server;
  status: SystemStatus;
  value: string;
  hint?: string;
  /** When set, the card links to a page with the details. */
  href?: string;
}

const DOT_CLASS: Record<SystemStatus, string> = {
  ok: "bg-primary",
  warn: "bg-amber-400",
  error: "bg-destructive",
};

const VALUE_CLASS: Record<SystemStatus, string> = {
  ok: "text-long",
  warn: "text-amber-400",
  error: "text-destructive",
};

function buildHealthCards(health: HealthCheck): StatusCardData[] {
  const c = health.checks;
  const cards: StatusCardData[] = [];

  // API — the health route itself responded, so the API is reachable.
  cards.push({
    key: "api",
    label: "API",
    icon: Server,
    status: "ok",
    value: `v${health.version.replace(/^v/, "")}`,
    hint: `runtime: ${health.runtime}`,
  });

  // Database (Supabase)
  if (c.supabase.connected) {
    cards.push({
      key: "db",
      label: "Database",
      icon: Database,
      status: "ok",
      value: `Connected${
        c.supabase.latency_ms != null ? ` (${c.supabase.latency_ms}ms)` : ""
      }`,
      hint: "Supabase (signals, watchlist, scan logs)",
    });
  } else if (c.supabase.configured) {
    cards.push({
      key: "db",
      label: "Database",
      icon: Database,
      status: "error",
      value: "Connection failed",
      hint:
        c.supabase.error ??
        "Supabase is configured but the connection check failed.",
    });
  } else {
    cards.push({
      key: "db",
      label: "Database",
      icon: Database,
      status: "warn",
      value: "Not configured",
      hint: "Set SUPABASE_URL / SUPABASE_SERVICE_KEY on the Worker",
    });
  }

  // Price feed — show the real probe price, not just the source name.
  cards.push({
    key: "prices",
    label: "Price Feed",
    icon: LineChart,
    status: c.prices.ok ? "ok" : "error",
    value: c.prices.ok
      ? `BTC $${c.prices.btc_price != null ? c.prices.btc_price.toLocaleString("en-US", { maximumFractionDigits: 0 }) : "—"}`
      : "Unreachable",
    hint: c.prices.ok
      ? `probe via ${c.prices.source}`
      : (c.prices.error ?? "Price sources unreachable"),
  });

  // Scan trigger (GitHub)
  cards.push({
    key: "github",
    label: "Scan Trigger",
    icon: Github,
    status: c.github.configured ? "ok" : "warn",
    value: c.github.configured ? "Token ready" : "GITHUB_TOKEN missing",
    hint: c.github.configured
      ? "workflow dispatch available"
      : (c.github.hint ?? "GITHUB_TOKEN not set on Worker"),
  });

  return cards;
}

function buildAgentCards(
  agents: AgentStatus | null,
  agentsError: string | null,
): StatusCardData[] {
  if (!agents) {
    return [
      {
        key: "agents",
        label: "Agent Fleet",
        icon: Bot,
        status: "warn",
        value: agentsError ? "Unavailable" : "Loading…",
        hint: agentsError ?? "GitHub Actions fleet status",
      },
    ];
  }

  const cards: StatusCardData[] = [];

  // One compact card per agent (scanner + hourly monitor).
  for (const a of agents.agents.slice(0, 2)) {
    const last = a.last_run;
    const conclusion = last?.conclusion ?? null;
    const status: SystemStatus =
      conclusion == null
        ? "warn"
        : conclusion === "success"
          ? "ok"
          : conclusion === "failure" || conclusion === "cancelled"
            ? "error"
            : "warn";
    cards.push({
      key: `agent-${a.key}`,
      label: a.label,
      icon: Bot,
      status,
      value:
        last == null
          ? "No runs yet"
          : (conclusion ?? last.status ?? "running"),
      hint: [
        last?.started_at ? `started ${timeAgo(last.started_at)}` : null,
        a.success_rate != null
          ? `${Math.round(a.success_rate * 100)}% success`
          : null,
      ]
        .filter(Boolean)
        .join(" · ") || a.description,
      href: "/agents",
    });
  }

  // Last scanner run (real data freshness — when the DB was last populated).
  const lastLog = agents.scan_logs[0] ?? null;
  cards.push({
    key: "last-scan",
    label: "Last Scan",
    icon: Clock,
    status:
      lastLog == null
        ? "warn"
        : lastLog.status === "success" || lastLog.status === "completed"
          ? "ok"
          : lastLog.error
            ? "error"
            : "warn",
    value:
      lastLog == null
        ? "—"
        : lastLog.finished_at
          ? timeAgo(lastLog.finished_at)
          : (lastLog.started_at ? `running…` : "—"),
    hint:
      lastLog == null
        ? "no scan_log rows yet"
        : [
            lastLog.total_coins != null ? `${lastLog.total_coins} coins` : null,
            lastLog.longs != null ? `${lastLog.longs}L` : null,
            lastLog.shorts != null ? `${lastLog.shorts}S` : null,
          ]
            .filter(Boolean)
            .join(" · ") || undefined,
    href: "/agents",
  });

  // News ingestion (24h)
  cards.push({
    key: "news",
    label: "News (24h)",
    icon: Newspaper,
    status: agents.news_count_24h == null ? "warn" : "ok",
    value: agents.news_count_24h != null ? String(agents.news_count_24h) : "—",
    hint: "ingested by the news agent in the last 24h",
  });

  return cards;
}

/**
 * System Monitoring section: polls /api/v1/health every 60s and
 * /api/v1/agents/status every 5 minutes; renders an honest status grid.
 */
export function SystemMonitor() {
  const [health, setHealth] = useState<HealthCheck | null>(null);
  const [agents, setAgents] = useState<AgentStatus | null>(null);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    try {
      const data = await api.health();
      if (!mountedRef.current) return;
      setHealth(data);
      setError(null);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(
        err instanceof ApiError
          ? err.message
          : "Failed to load system health",
      );
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  const loadAgents = useCallback(async () => {
    try {
      const data = await api.agentsStatus();
      if (!mountedRef.current) return;
      setAgents(data);
      setAgentsError(null);
    } catch (err) {
      if (!mountedRef.current) return;
      setAgentsError(
        err instanceof ApiError ? err.message : "Agent status unavailable",
      );
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    // Defer the first poll to a macrotask so the effect body stays
    // setState-free (react-hooks/set-state-in-effect).
    const first = setTimeout(() => {
      void load();
      void loadAgents();
    }, 0);
    const t = setInterval(() => void load(), 60_000);
    const ta = setInterval(() => void loadAgents(), 300_000);
    return () => {
      mountedRef.current = false;
      clearTimeout(first);
      clearInterval(t);
      clearInterval(ta);
    };
  }, [load, loadAgents]);

  const refresh = () => {
    setPending(true);
    Promise.all([load(), loadAgents()]).finally(() => {
      if (mountedRef.current) setPending(false);
    });
  };

  const healthCards = health ? buildHealthCards(health) : [];
  const agentCards = buildAgentCards(agents, agentsError);
  const cards = [...healthCards, ...agentCards];
  const degraded = health?.status === "degraded";

  // Aggregate real errors (health checks + last failed scan) into one line.
  const errorLines: string[] = [];
  if (health) {
    const c = health.checks;
    if (!c.supabase.connected && c.supabase.error) errorLines.push(c.supabase.error);
    if (!c.prices.ok && c.prices.error) errorLines.push(c.prices.error);
  }
  const lastFailedScan = agents?.scan_logs.find((l) => l.error);
  if (lastFailedScan?.error) errorLines.push(`last scan: ${lastFailedScan.error}`);
  if (agentsError) errorLines.push(agentsError);

  return (
    <section id="system" className="mt-8 scroll-mt-16" aria-label="System monitoring">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
            <Activity className="size-4 text-primary" aria-hidden="true" />
            System Monitoring
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Live status of the platform&apos;s backend — API, database, market
            data providers and the GitHub Actions agent fleet.{" "}
            <Link href="/agents" className="underline underline-offset-2 hover:text-foreground">
              Full agent console →
            </Link>
          </p>
          <p className="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
            {health ? (
              <>
                <span
                  className={cn(
                    "inline-flex size-2 rounded-full",
                    degraded ? "bg-amber-400" : "bg-primary",
                    "animate-pulse",
                  )}
                  aria-hidden="true"
                />
                {degraded
                  ? "Degraded — some checks need attention."
                  : "All systems operational."}
              </>
            ) : (
              "Checking platform health…"
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {health && (
            <span className="text-xs text-muted-foreground">
              Health checked {formatDateTime(health.time)} · auto 60s / agents 5min
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={refresh}
            disabled={pending}
            className="gap-1.5"
          >
            <RefreshCw
              className={cn("size-3.5", pending && "animate-spin")}
              aria-hidden="true"
            />
            Refresh
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      ) : error && !health ? (
        <div className="mt-4">
          <ErrorState message={error} onRetry={refresh} className="py-6" />
        </div>
      ) : (
        <>
          {errorLines.length > 0 && (
            <div
              className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              role="alert"
            >
              <ul className="list-inside list-disc space-y-0.5">
                {errorLines.slice(0, 4).map((line, i) => (
                  <li key={i} className="truncate">
                    {line}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
            {cards.map((card) => {
              const Icon = card.icon;
              // Timestamps / info values read as plain text, never colored.
              const valueClass =
                card.key === "last-scan" || card.key === "news"
                  ? "text-foreground"
                  : VALUE_CLASS[card.status];
              const inner = (
                <div
                  className={cn(
                    "flex min-h-28 flex-col justify-between rounded-xl border border-border bg-card p-4 transition-colors",
                    card.href && "hover:border-primary/40",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          DOT_CLASS[card.status],
                        )}
                        aria-hidden="true"
                      />
                      {card.label}
                    </span>
                    <Icon
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </div>
                  <div className="mt-3">
                    <p
                      className={cn(
                        "font-mono text-sm font-semibold tabular-nums",
                        valueClass,
                      )}
                    >
                      {card.value}
                    </p>
                    {card.hint && (
                      <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                        {card.hint}
                      </p>
                    )}
                  </div>
                </div>
              );
              return card.href ? (
                <Link key={card.key} href={card.href} className="block">
                  {inner}
                </Link>
              ) : (
                <div key={card.key}>{inner}</div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
