"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  createChart,
  CandlestickSeries,
  HistogramSeries,
  ColorType,
  CrosshairMode,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { CandlestickChart, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { api, ApiError } from "@/lib/api";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";

// Theme colors (match globals.css: long=turquoise oklch(0.80 0.13 175),
// short=red oklch(0.65 0.22 25)); charts need concrete sRGB strings.
const UP_COLOR = "#3ecfae";
const DOWN_COLOR = "#ea5550";

type Tf = "15" | "60" | "240" | "D";
const TF_LABEL: Record<Tf, string> = {
  "15": "15m",
  "60": "1h",
  "240": "4h",
  D: "1D",
};
const TFS: Tf[] = ["15", "60", "240", "D"];

interface Candle {
  time: number; // unix ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface KlinesResponse {
  symbol: string;
  interval: string;
  source: string | null;
  candles: Candle[];
  count: number;
}

interface HoverInfo {
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  time: number;
}

function fmtPrice(n: number): string {
  if (n >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (n >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return n.toLocaleString("en-US", { maximumFractionDigits: 6 });
}

function fmtVol(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

function fmtTime(unixMs: number): string {
  return new Date(unixMs).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/**
 * Interactive candlestick chart (TradingView Lightweight Charts) fed by the
 * project's real kline chain (Bybit -> Binance mirror). No demo data — when
 * both providers fail, an honest unavailable state is shown.
 */
export function CandleChart({ symbol }: { symbol: string }) {
  const [tf, setTf] = useState<Tf>("60");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [source, setSource] = useState<string | null>(null);
  const [hover, setHover] = useState<HoverInfo | null>(null);
  const reqId = useRef(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);

  const load = useCallback(
    async (timeframe: Tf) => {
      const id = ++reqId.current;
      setLoading(true);
      try {
        const data = await api.klines(symbol, timeframe, 300);
        if (id !== reqId.current) return;
        setCandles(data.candles);
        setSource(data.source);
        setError(null);
      } catch (err) {
        if (id !== reqId.current) return;
        setCandles([]);
        setSource(null);
        setError(
          err instanceof ApiError ? err.message : "Failed to load chart data",
        );
      } finally {
        if (id === reqId.current) setLoading(false);
      }
    },
    [symbol],
  );

  // Create the chart once; destroy on unmount.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "#9ca3af",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: "rgba(148, 163, 184, 0.08)" },
        horzLines: { color: "rgba(148, 163, 184, 0.08)" },
      },
      rightPriceScale: { borderColor: "rgba(148, 163, 184, 0.2)" },
      timeScale: {
        borderColor: "rgba(148, 163, 184, 0.2)",
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { labelBackgroundColor: "#1f2937" },
        horzLine: { labelBackgroundColor: "#1f2937" },
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: UP_COLOR,
      downColor: DOWN_COLOR,
      wickUpColor: UP_COLOR,
      wickDownColor: DOWN_COLOR,
      borderVisible: false,
      priceFormat: { type: "price", precision: 6, minMove: 0.000001 },
    });

    const volSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "vol",
      color: UP_COLOR,
    });
    chart.priceScale("vol").applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });

    chart.subscribeCrosshairMove((param) => {
      const bar = param.seriesData.get(candleSeries) as
        | CandlestickData<UTCTimestamp>
        | undefined;
      const volBar = param.seriesData.get(volSeries) as
        | HistogramData<UTCTimestamp>
        | undefined;
      if (bar && param.time) {
        setHover({
          o: bar.open,
          h: bar.high,
          l: bar.low,
          c: bar.close,
          v: volBar?.value ?? 0,
          time: Number(param.time) * 1000,
        });
      } else {
        setHover(null);
      }
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volSeriesRef.current = volSeries;

    return () => {
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volSeriesRef.current = null;
    };
  }, []);

  // Feed data whenever candles change.
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const volSeries = volSeriesRef.current;
    if (!chart || !candleSeries || !volSeries) return;

    if (candles.length === 0) {
      candleSeries.setData([]);
      volSeries.setData([]);
      return;
    }

    // lightweight-charts needs ascending, unique unix-second timestamps.
    const seen = new Set<number>();
    const unique = candles.filter((c) => {
      const t = Math.floor(c.time / 1000);
      if (seen.has(t)) return false;
      seen.add(t);
      return true;
    });

    // Match the price-axis precision to the coin's magnitude
    // (BTC ~ 2dp, sub-dollar coins need up to 6dp).
    const price = unique[unique.length - 1].close;
    const precision = price >= 100 ? 2 : price >= 1 ? 3 : 6;
    const minMove = Number(Math.pow(10, -precision));
    candleSeries.applyOptions({
      priceFormat: { type: "price", precision, minMove },
    });

    const cData: CandlestickData<UTCTimestamp>[] = unique.map((c) => ({
      time: Math.floor(c.time / 1000) as UTCTimestamp,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
    }));
    const vData: HistogramData<UTCTimestamp>[] = unique.map((c) => ({
      time: Math.floor(c.time / 1000) as UTCTimestamp,
      value: c.volume,
      color:
        c.close >= c.open
          ? `${UP_COLOR}55` // ~33% alpha for volume bars
          : `${DOWN_COLOR}55`,
    }));

    candleSeries.setData(cData);
    volSeries.setData(vData);
    chart.timeScale().fitContent();
  }, [candles]);

  useEffect(() => {
    if (!symbol) return;
    const t = setTimeout(() => void load(tf), 0);
    return () => clearTimeout(t);
  }, [load, tf, symbol]);

  const refresh = () => void load(tf);

  // Legend: hovered candle, else the latest one (honest — real values only).
  const last = candles.length > 0 ? candles[candles.length - 1] : null;
  const info: HoverInfo | null =
    hover ??
    (last
      ? {
          o: last.open,
          h: last.high,
          l: last.low,
          c: last.close,
          v: last.volume,
          time: last.time,
        }
      : null);
  const up = info ? info.c >= info.o : true;

  return (
    <div className="rounded-lg border border-border bg-card">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex items-center gap-2">
          <CandlestickChart
            className="size-4 text-muted-foreground"
            aria-hidden="true"
          />
          <span className="text-sm font-semibold">
            {symbol}/USDT Chart
          </span>
          {source && (
            <span className="hidden rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground sm:inline">
              {source}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-md border border-border bg-background p-0.5">
            {TFS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTf(t)}
                aria-pressed={tf === t}
                className={cn(
                  "rounded px-2 py-1 text-xs font-medium transition-colors",
                  tf === t
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {TF_LABEL[t]}
              </button>
            ))}
          </div>
          <Button
            variant="outline"
            size="icon"
            className="size-8"
            onClick={refresh}
            disabled={loading}
            aria-label="Refresh chart"
          >
            <RefreshCw
              className={cn("size-3.5", loading && "animate-spin")}
              aria-hidden="true"
            />
          </Button>
        </div>
      </div>

      {/* OHLC legend */}
      {info && !loading && !error && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pt-2 font-mono text-[11px] text-muted-foreground">
          <span className="text-foreground">{fmtTime(info.time)}</span>
          <span>
            O <span className={cn(up ? "text-long" : "text-short")}>{fmtPrice(info.o)}</span>
          </span>
          <span>
            H <span className={cn(up ? "text-long" : "text-short")}>{fmtPrice(info.h)}</span>
          </span>
          <span>
            L <span className={cn(up ? "text-long" : "text-short")}>{fmtPrice(info.l)}</span>
          </span>
          <span>
            C <span className={cn(up ? "text-long" : "text-short")}>{fmtPrice(info.c)}</span>
          </span>
          <span>Vol {fmtVol(info.v)}</span>
        </div>
      )}

      {/* Chart body — the container is ALWAYS mounted (the chart is created
          once on mount and must not be torn down by loading overlays). */}
      <div className="relative h-[360px] w-full px-1 pb-1">
        <div
          ref={containerRef}
          className={cn("h-full w-full", (loading || error || candles.length === 0) && "invisible")}
        />
        {loading && (
          <Skeleton className="absolute inset-2 rounded-md" />
        )}
        {!loading && error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
            <CandlestickChart
              className="size-8 text-muted-foreground/50"
              aria-hidden="true"
            />
            <p className="text-sm font-medium text-muted-foreground">
              Chart data unavailable
            </p>
            <p className="max-w-sm text-xs text-muted-foreground/80">
              {error}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={refresh}
              className="mt-1"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              Retry
            </Button>
          </div>
        )}
        {!loading && !error && candles.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
            No candle data for {symbol}/USDT
          </div>
        )}
      </div>
    </div>
  );
}
