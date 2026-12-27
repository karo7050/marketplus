"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  Bot,
  RefreshCw,
  Radar,
  Eye,
  Rocket,
  Newspaper,
  CircleCheck,
  CircleX,
  CircleDashed,
  Clock,
  ExternalLink,
  Play,
  Terminal,
} from "lucide-react";
import { api, ApiError, type AgentStatus } from "@/lib/api";
import { timeAgo, formatPrice, formatPercent, baseSymbol } from "@/lib/format";
import { ErrorState } from "@/components/common/states";

const AGENT_ICONS: Record<string, typeof Radar> = {
  scanner: Radar,
  monitor: Eye,
  deploy: Rocket,
};

function runTone(conclusion: string | null, status: string): string {
  if (status !== "completed") return "text-muted-foreground";
  if (conclusion === "success") return "text-long";
  if (conclusion === "failure") return "text-short";
  return "text-muted-foreground";
}

function RunIcon({ conclusion, status }: { conclusion: string | null; status: string }) {
  if (status === "in_progress" || status === "queued")
    return <CircleDashed className="size-3.5 animate-spin" aria-hidden="true" />;
  if (conclusion === "success")
    return <CircleCheck className="size-3.5" aria-hidden="true" />;
  if (conclusion === "failure")
    return <CircleX className="size-3.5" aria-hidden="true" />;
  return <CircleDashed className="size-3.5" aria-hidden="true" />;
}

export default function AgentsPage() {
  const [data, setData] = useState<AgentStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    try {
      const d = await api.agentsStatus();
      if (id !== reqId.current) return;
      setData(d);
      setError(null);
    } catch (err) {
      if (id !== reqId.current) return;
      setError(err instanceof ApiError ? err.message : "Failed to load agent status");
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const runScan = async () => {
    if (scanning) return;
    setScanning(true);
    setScanMsg(null);
    try {
      const res = await api.runScan();
      setScanMsg(res.message || "Scan dispatched — the Scanner Agent is starting on GitHub Actions.");
      setTimeout(() => void load(), 4000);
    } catch (err) {
      setScanMsg(err instanceof ApiError ? err.message : "Failed to dispatch scan");
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 sm:py-8">
      {/* Heading */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
            <Bot className="size-5 text-primary" aria-hidden="true" />
            Agents Console
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Live status of the MarketPlus agent fleet — real GitHub Actions runs, scan records and monitor state.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={runScan} disabled={scanning}>
            <Play className={cn("size-3.5", scanning && "animate-pulse")} aria-hidden="true" />
            Run Scan
          </Button>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>
      {scanMsg && (
        <p className="mt-3 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
          {scanMsg}
        </p>
      )}

      {loading ? (
        <div className="mt-5 grid gap-3 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-56" />
          ))}
        </div>
      ) : error ? (
        <ErrorState message={error} onRetry={() => void load()} className="mt-5 py-8" />
      ) : (
        data && (
          <>
            {/* Agent cards */}
            <div className="mt-5 grid gap-3 lg:grid-cols-3">
              {data.agents.map((agent) => {
                const Icon = AGENT_ICONS[agent.key] || Bot;
                const last = agent.last_run;
                return (
                  <div key={agent.key} className="rounded-lg border border-border bg-card p-4">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Icon className="size-4 text-primary" aria-hidden="true" />
                        <span className="text-sm font-semibold">{agent.label}</span>
                      </div>
                      {agent.success_rate != null && (
                        <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {/* success_rate is a 0..1 fraction — formatPercent
                              expects percent units, so scale by 100 */}
                          {formatPercent(agent.success_rate * 100, 0)} ok
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {agent.description}
                    </p>

                    <div className="mt-3 rounded-md border border-border bg-background/50 p-3">
                      {last ? (
                        <>
                          <div className="flex items-center gap-1.5 text-xs font-medium">
                            <RunIcon conclusion={last.conclusion} status={last.status} />
                            <span className={runTone(last.conclusion, last.status)}>
                              {last.status === "completed"
                                ? (last.conclusion || "finished").toUpperCase()
                                : last.status.toUpperCase()}
                            </span>
                            {last.duration_sec != null && (
                              <span className="inline-flex items-center gap-0.5 text-muted-foreground">
                                <Clock className="size-3" aria-hidden="true" />
                                {last.duration_sec}s
                              </span>
                            )}
                            <span className="ml-auto text-muted-foreground">
                              {timeAgo(last.started_at)}
                            </span>
                          </div>
                          <a
                            href={last.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-2 inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                          >
                            View run on GitHub
                            <ExternalLink className="size-3" aria-hidden="true" />
                          </a>
                        </>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          No runs found
                          {!data.github_configured &&
                            " — GITHUB_TOKEN missing on the Worker"}
                        </p>
                      )}
                    </div>

                    {agent.runs.length > 1 && (
                      <div className="mt-2 flex gap-1">
                        {agent.runs.slice(0, 8).map((r) => (
                          <span
                            key={r.id}
                            title={`${r.status} ${r.conclusion ?? ""} — ${timeAgo(r.started_at)}`}
                            className={cn(
                              "h-1.5 flex-1 rounded-full",
                              r.status !== "completed"
                                ? "bg-muted-foreground/40 animate-pulse"
                                : r.conclusion === "success"
                                  ? "bg-long"
                                  : r.conclusion === "failure"
                                    ? "bg-short"
                                    : "bg-muted-foreground/40",
                            )}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Info strip */}
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-border bg-card px-4 py-3">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">News (24h)</p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
                  {data.news_count_24h ?? "—"}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-card px-4 py-3">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                  Monitor tracked coins
                </p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
                  {data.monitor_watchlist.available ? data.monitor_watchlist.coins.length : "—"}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-card px-4 py-3">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">GitHub</p>
                <p className={cn("mt-1 text-sm font-semibold", data.github_configured ? "text-long" : "text-short")}>
                  {data.github_configured ? "Configured" : "Missing token"}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-card px-4 py-3">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Supabase</p>
                <p className={cn("mt-1 text-sm font-semibold", data.supabase_configured ? "text-long" : "text-short")}>
                  {data.supabase_configured ? "Configured" : "Not configured"}
                </p>
              </div>
            </div>

            {/* Monitor watchlist */}
            <section className="mt-6">
              <h2 className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <Eye className="size-3.5" aria-hidden="true" />
                Monitor Agent — tracked watchlist (Telegram-synced)
              </h2>
              {data.monitor_watchlist.available && data.monitor_watchlist.coins.length > 0 ? (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {data.monitor_watchlist.coins.map((c) => {
                    // Honest distance calculation only with both prices present.
                    const dist =
                      c.current_price && c.entry_price
                        ? ((c.entry_price - c.current_price) / c.current_price) * 100
                        : null;
                    return (
                      <div key={c.symbol} className="rounded-lg border border-border bg-card p-4">
                        <div className="flex items-center justify-between">
                          <Link
                            href={`/coin/${baseSymbol(c.symbol)}`}
                            className="text-sm font-semibold hover:text-primary"
                          >
                            {c.symbol}
                          </Link>
                          <span
                            className={cn(
                              "rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase",
                              c.direction === "LONG"
                                ? "bg-long text-long"
                                : c.direction === "SHORT"
                                  ? "bg-short text-short"
                                  : "bg-muted text-muted-foreground",
                            )}
                          >
                            {c.direction}
                          </span>
                        </div>
                        <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                          <span>Status</span>
                          <span className="text-right text-foreground">{c.status || "—"}</span>
                          <span>Entry</span>
                          <span className="text-right font-mono text-foreground">
                            {c.entry_price != null ? formatPrice(c.entry_price) : "—"}
                          </span>
                          <span>Live</span>
                          <span className="text-right font-mono text-foreground">
                            {c.current_price != null ? formatPrice(c.current_price) : "—"}
                            {dist != null && (
                              <span className="ml-1 opacity-70">({formatPercent(dist)})</span>
                            )}
                          </span>
                          <span>Stop</span>
                          <span className="text-right font-mono text-foreground">
                            {c.stop_loss != null ? formatPrice(c.stop_loss) : "—"}
                          </span>
                          <span>Updated</span>
                          <span className="text-right">{timeAgo(c.last_update) || "—"}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-lg border border-border bg-card p-4 text-xs text-muted-foreground">
                  {data.monitor_watchlist.error ||
                    "Monitor state file not found yet — it is committed by the hourly workflow after its first run."}
                </div>
              )}
            </section>

            {/* Scan log */}
            <section className="mt-6">
              <h2 className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <Terminal className="size-3.5" aria-hidden="true" />
                Scanner run records (scan_log)
              </h2>
              {data.scan_logs.length === 0 ? (
                <div className="rounded-lg border border-border bg-card p-4 text-xs text-muted-foreground">
                  No scan_log records yet — the next Scanner Agent run will write them.
                </div>
              ) : (
                <div className="overflow-hidden rounded-lg border border-border">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
                        <th className="px-3 py-2 font-medium">Started</th>
                        <th className="px-3 py-2 font-medium">Coins</th>
                        <th className="px-3 py-2 font-medium">Longs</th>
                        <th className="px-3 py-2 font-medium">Shorts</th>
                        <th className="px-3 py-2 font-medium">Duration</th>
                        <th className="px-3 py-2 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.scan_logs.map((r) => {
                        const dur =
                          r.started_at && r.finished_at
                            ? Math.round(
                                (new Date(r.finished_at).getTime() -
                                  new Date(r.started_at).getTime()) / 1000,
                              )
                            : null;
                        return (
                          <tr key={r.id} className="border-b border-border/60 last:border-0">
                            <td className="px-3 py-2 text-xs">
                              {timeAgo(r.started_at)}
                              {r.run_id && (
                                <span className="ml-2 font-mono text-[10px] text-muted-foreground">
                                  {r.run_id.slice(0, 8)}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 font-mono tabular-nums">{r.total_coins ?? "—"}</td>
                            <td className="px-3 py-2 font-mono tabular-nums text-long">{r.longs ?? "—"}</td>
                            <td className="px-3 py-2 font-mono tabular-nums text-short">{r.shorts ?? "—"}</td>
                            <td className="px-3 py-2 font-mono tabular-nums text-xs text-muted-foreground">
                              {dur != null ? `${dur}s` : "running…"}
                            </td>
                            <td className="px-3 py-2">
                              <span
                                className={cn(
                                  "text-xs font-semibold uppercase",
                                  (r.status || "").toLowerCase() === "completed"
                                    ? "text-long"
                                    : (r.status || "").toLowerCase() === "running"
                                      ? "text-foreground"
                                      : "text-short",
                                )}
                              >
                                {r.status || "—"}
                                {r.error ? ` — ${r.error}` : ""}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )
      )}
    </div>
  );
}
