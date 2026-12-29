"use client";

// ====== MiniCandles — real-data candlestick preview for tables/cards ======
//
// Draws a small SVG candlestick chart from REAL market data served by
// /api/v1/market/klines (Bybit -> OKX -> Binance chain). Nothing synthetic:
// when the upstream chain fails, the cell honestly shows an em dash instead
// of fake candles.
//
// Performance contract (a 50-row table must not stampede the API):
//   - fetch is lazy: only when the cell scrolls into view (IntersectionObserver)
//   - module-level cache with TTL (1D: 60s, 1W: 5min — weekly barely moves)
//   - a small concurrency queue (max 4 in-flight kline requests)
// The whole cell is a link to the full interactive chart (/coin/<SYM>).

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";

export type MiniTf = "D" | "W";

interface MiniCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

const BARS = 40;
const UP = "#26a69a";
const DOWN = "#ef5350";
const WICK = "rgba(140,150,165,0.9)";

const cache = new Map<string, { at: number; candles: MiniCandle[] | null }>();
const TTL = (tf: MiniTf) => (tf === "W" ? 5 * 60_000 : 60_000);

// Tiny concurrency-limited fetch queue.
const queue: (() => void)[] = [];
let inFlight = 0;
const MAX_IN_FLIGHT = 4;

function pump(next: () => void) {
  queue.push(next);
  drain();
}

function drain() {
  while (inFlight < MAX_IN_FLIGHT && queue.length > 0) {
    const job = queue.shift()!;
    inFlight += 1;
    void job();
  }
}

function done() {
  inFlight -= 1;
  drain();
}

async function loadCandles(symbol: string, tf: MiniTf): Promise<MiniCandle[] | null> {
  const key = `${symbol}:${tf}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL(tf)) return hit.candles;
  return new Promise((resolve) => {
    pump(async () => {
      try {
        const res = await api.klines(symbol, tf, 50);
        const candles = (res.candles ?? [])
          .slice(-BARS)
          .filter(
            (c) =>
              Number.isFinite(c.open) &&
              Number.isFinite(c.high) &&
              Number.isFinite(c.low) &&
              Number.isFinite(c.close),
          );
        const data = candles.length >= 3 ? candles : null;
        cache.set(key, { at: Date.now(), candles: data });
        resolve(data);
      } catch {
        // Cache failures briefly so a dead symbol does not retry on every render.
        cache.set(key, { at: Date.now(), candles: null });
        resolve(null);
      } finally {
        done();
      }
    });
  });
}

interface MiniCandlesProps {
  symbol: string;
  tf: MiniTf;
  height?: number;
  className?: string;
}

export function MiniCandles({ symbol, tf, height = 30, className }: MiniCandlesProps) {
  const [candles, setCandles] = useState<MiniCandle[] | null | undefined>(undefined);
  const ref = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let started = false;
    const run = () => {
      if (started) return;
      started = true;
      void loadCandles(symbol, tf).then((data) => {
        if (mountedRef.current) setCandles(data);
      });
    };
    // If it is already visible, IntersectionObserver still fires on subscribe.
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) run();
      },
      { rootMargin: "120px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [symbol, tf]);

  const W = 100;
  const H = 40;

  let body: React.ReactNode;
  if (candles === undefined) {
    // Loading — subtle placeholder bars (layout is honest: no fake candles).
    body = (
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={height} preserveAspectRatio="none">
        <rect x="4" y={H / 2 - 6} width={W - 8} height="12" rx="2" fill="rgba(148,163,184,0.14)" />
      </svg>
    );
  } else if (candles === null) {
    body = (
      <div
        className="flex items-center justify-center text-[10px] text-muted-foreground"
        style={{ height }}
        title="Kline data unavailable for this symbol"
      >
        —
      </div>
    );
  } else {
    const hi = Math.max(...candles.map((c) => c.high));
    const lo = Math.min(...candles.map((c) => c.low));
    const span = hi - lo || 1;
    const y = (v: number) => ((hi - v) / span) * (H - 6) + 3;
    const slot = W / candles.length;
    const bw = Math.max(1.6, slot * 0.55);
    const first = candles[0];
    const last = candles[candles.length - 1];
    const pct = ((last.close - first.close) / first.close) * 100;
    const stroke = last.close >= first.close ? UP : DOWN;
    body = (
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        height={height}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${symbol} ${tf === "W" ? "weekly" : "daily"} candles, ${pct.toFixed(1)}% over window`}
      >
        {candles.map((c, i) => {
          const x = i * slot + slot / 2;
          const up = c.close >= c.open;
          const col = up ? UP : DOWN;
          const yO = y(c.open);
          const yC = y(c.close);
          const top = Math.min(yO, yC);
          const h = Math.max(1, Math.abs(yC - yO));
          return (
            <g key={c.time}>
              <line x1={x} x2={x} y1={y(c.high)} y2={y(c.low)} stroke={WICK} strokeWidth={0.7} />
              <rect x={x - bw / 2} y={top} width={bw} height={h} fill={col} />
            </g>
          );
        })}
        <text
          x={W - 1.5}
          y={8}
          textAnchor="end"
          fontSize="8"
          fontWeight="600"
          fill={stroke}
        >
          {pct >= 0 ? "+" : ""}
          {pct.toFixed(1)}%
        </text>
      </svg>
    );
  }

  return (
    <Link
      href={`/coin/${encodeURIComponent(symbol)}`}
      ref={ref as React.Ref<HTMLAnchorElement>}
      className={`block rounded-md border border-border/60 bg-muted/20 p-0.5 transition-colors hover:border-primary/50 hover:bg-muted/40 ${className ?? ""}`}
      title={`Open full ${symbol} chart`}
      aria-label={`Open full chart for ${symbol}`}
    >
      {body}
    </Link>
  );
}

/** Small segmented D/W toggle used above tables and grids. */
export function MiniTfToggle({
  value,
  onChange,
}: {
  value: MiniTf;
  onChange: (tf: MiniTf) => void;
}) {
  return (
    <div
      className="inline-flex overflow-hidden rounded-md border border-border"
      role="group"
      aria-label="Mini chart timeframe"
    >
      {(["D", "W"] as MiniTf[]).map((tf) => (
        <button
          key={tf}
          type="button"
          onClick={() => onChange(tf)}
          className={`px-2.5 py-1.5 text-xs font-medium transition-colors ${
            value === tf
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:bg-muted"
          }`}
          aria-pressed={value === tf}
        >
          {tf === "D" ? "1D" : "1W"}
        </button>
      ))}
    </div>
  );
}
