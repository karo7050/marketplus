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
  type ISeriesPrimitive,
  type IPrimitivePaneView,
  type IPrimitivePaneRenderer,
  type MouseEventParams,
  type ITimeScaleApi,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { CanvasRenderingTarget2D } from "fancy-canvas";
import {
  CandlestickChart,
  RefreshCw,
  Minus,
  TrendingUp,
  Eraser,
  Pencil,
} from "lucide-react";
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

// ====== Drawing tools (horizontal lines + trendlines) ======
// Anchors are {time, price} pairs captured from real chart clicks and stored
// per symbol+timeframe in localStorage. Rendered as Lightweight Charts
// primitives converted to pixel coordinates at draw time (resize-safe).

interface DrawPoint {
  time: number; // unix seconds (candle open)
  price: number;
}
interface Drawing {
  type: "hline" | "trend";
  points: DrawPoint[]; // hline: 1 point, trend: 2 points
}

type DrawCoords = () => {
  pts: { x: number | null; y: number | null }[];
  fullWidth: boolean;
  color: string;
  label?: string;
};

class DrawRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly _coords: DrawCoords) {}

  draw(target: CanvasRenderingTarget2D): void {
    target.useMediaCoordinateSpace((scope) => {
      const c = this._coords();
      const ctx = scope.context;
      ctx.save();
      ctx.strokeStyle = c.color;
      ctx.fillStyle = c.color;
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 3]);

      if (c.fullWidth) {
        const y = c.pts[0]?.y;
        if (y == null) {
          ctx.restore();
          return;
        }
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(scope.mediaSize.width, y);
        ctx.stroke();
        if (c.label) {
          ctx.font = "10px ui-monospace, monospace";
          const w = ctx.measureText(c.label).width + 8;
          ctx.globalAlpha = 0.9;
          ctx.fillStyle = "rgba(20, 24, 31, 0.85)";
          ctx.fillRect(scope.mediaSize.width - w - 4, y - 8, w, 16);
          ctx.fillStyle = c.color;
          ctx.fillText(c.label, scope.mediaSize.width - w, y + 3.5);
        }
      } else if (
        c.pts.length >= 2 &&
        c.pts[0].x != null &&
        c.pts[0].y != null &&
        c.pts[1].x != null &&
        c.pts[1].y != null
      ) {
        ctx.beginPath();
        ctx.moveTo(c.pts[0].x as number, c.pts[0].y as number);
        ctx.lineTo(c.pts[1].x as number, c.pts[1].y as number);
        ctx.stroke();
      }
      ctx.restore();
    });
  }
}

class HorizontalLinePrimitive implements ISeriesPrimitive {
  private readonly _view: IPrimitivePaneView;
  constructor(
    private readonly _series: ISeriesApi<"Candlestick">,
    private readonly _price: number,
  ) {
    this._view = {
      renderer: () =>
        new DrawRenderer(() => ({
          pts: [{ x: null, y: this._series.priceToCoordinate(this._price) }],
          fullWidth: true,
          color: DOWN_COLOR,
          label: fmtPrice(this._price),
        })),
    };
  }
  paneViews(): IPrimitivePaneView[] {
    return [this._view];
  }
}

class TrendLinePrimitive implements ISeriesPrimitive {
  private readonly _view: IPrimitivePaneView;
  constructor(
    private readonly _series: ISeriesApi<"Candlestick">,
    private readonly _ts: ITimeScaleApi<Time>,
    private readonly _points: [DrawPoint, DrawPoint],
  ) {
    this._view = {
      renderer: () =>
        new DrawRenderer(() => ({
          pts: this._points.map((p) => ({
            x: this._ts.timeToCoordinate(p.time as UTCTimestamp),
            y: this._series.priceToCoordinate(p.price),
          })),
          fullWidth: false,
          color: UP_COLOR,
        })),
    };
  }
  paneViews(): IPrimitivePaneView[] {
    return [this._view];
  }
}

function drawStorageKey(symbol: string, tf: string): string {
  return `mp-draw-${symbol.toUpperCase()}-${tf}`;
}

function loadDrawings(symbol: string, tf: string): Drawing[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(drawStorageKey(symbol, tf));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as Drawing[]) : [];
  } catch {
    return [];
  }
}

function saveDrawings(symbol: string, tf: string, drawings: Drawing[]): void {
  try {
    window.localStorage.setItem(
      drawStorageKey(symbol, tf),
      JSON.stringify(drawings),
    );
  } catch {
    /* storage unavailable — drawings stay session-only */
  }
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
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [drawMode, setDrawMode] = useState<"none" | "hline" | "trend">("none");
  const [trendPending, setTrendPending] = useState(false);
  const reqId = useRef(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const drawModeRef = useRef<"none" | "hline" | "trend">("none");
  const pendingPointRef = useRef<DrawPoint | null>(null);
  const primitivesRef = useRef<ISeriesPrimitive[]>([]);
  // Stable hooks used by the one-time chart click subscription.
  const addDrawingRef = useRef<(d: Drawing) => void>(() => {});
  const setModeRefRef = useRef<(m: "none" | "hline" | "trend") => void>(() => {});
  const setTrendPendingRef = useRef<(v: boolean) => void>(() => {});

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

    // Drawing-mode click handling. Mode lives in a ref so the subscription
    // is created once; Escape/toolbar buttons update the ref via setModeRef.
    chart.subscribeClick((param: MouseEventParams) => {
      const mode = drawModeRef.current;
      if (mode === "none" || !param.point) return;
      const price = candleSeries.coordinateToPrice(param.point.y);
      if (price == null) return;
      const rawTime = param.time ?? chart.timeScale().coordinateToTime(param.point.x);
      const time = rawTime != null ? Number(rawTime) : 0;
      const point: DrawPoint = { time, price };

      if (mode === "hline") {
        addDrawingRef.current({ type: "hline", points: [point] });
        setModeRefRef.current("none");
      } else if (mode === "trend") {
        const pending = pendingPointRef.current;
        if (!pending) {
          pendingPointRef.current = point;
          setTrendPendingRef.current(true);
        } else {
          addDrawingRef.current({ type: "trend", points: [pending, point] });
          pendingPointRef.current = null;
          setTrendPendingRef.current(false);
          setModeRefRef.current("none");
        }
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

  // ---- Drawing tools ----

  const setMode = useCallback((mode: "none" | "hline" | "trend") => {
    drawModeRef.current = mode;
    pendingPointRef.current = null;
    setTrendPending(false);
    setDrawMode(mode);
  }, []);

  // Keep the click-subscription hooks pointing at the latest callbacks.
  useEffect(() => {
    addDrawingRef.current = (d: Drawing) => {
      setDrawings((prev) => {
        const next = [...prev, d];
        saveDrawings(symbol, tf, next);
        return next;
      });
    };
    setModeRefRef.current = setMode;
    setTrendPendingRef.current = setTrendPending;
  });

  const clearDrawings = () => {
    setDrawings([]);
    saveDrawings(symbol, tf, []);
  };

  // Load persisted drawings whenever the symbol or timeframe changes.
  useEffect(() => {
    const t = setTimeout(() => setDrawings(loadDrawings(symbol, tf)), 0);
    return () => clearTimeout(t);
  }, [symbol, tf]);

  // Attach / detach primitives to mirror the current drawing state.
  useEffect(() => {
    const series = candleSeriesRef.current;
    const chart = chartRef.current;
    if (!series || !chart) return;
    for (const p of primitivesRef.current) {
      try {
        series.detachPrimitive(p);
      } catch {
        /* already detached */
      }
    }
    primitivesRef.current = [];
    for (const d of drawings) {
      let prim: ISeriesPrimitive | null = null;
      if (d.type === "hline" && d.points[0]) {
        prim = new HorizontalLinePrimitive(series, d.points[0].price);
      } else if (d.type === "trend" && d.points.length >= 2) {
        prim = new TrendLinePrimitive(
          series,
          chart.timeScale(),
          [d.points[0], d.points[1]],
        );
      }
      if (prim) {
        try {
          series.attachPrimitive(prim);
          primitivesRef.current.push(prim);
        } catch {
          /* skip malformed primitive */
        }
      }
    }
  }, [drawings, tf, symbol]);

  // Cancel active drawing mode with Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMode("none");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setMode]);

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

          {/* Drawing tools */}
          <div className="flex items-center gap-1 rounded-md border border-border bg-background p-0.5">
            <button
              type="button"
              onClick={() => setMode(drawMode === "hline" ? "none" : "hline")}
              aria-pressed={drawMode === "hline"}
              title="Horizontal price line (Esc to cancel)"
              aria-label="Draw horizontal line"
              className={cn(
                "flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors",
                drawMode === "hline"
                  ? "bg-short text-short"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Minus className="size-3.5" aria-hidden="true" />
              H-Line
            </button>
            <button
              type="button"
              onClick={() => setMode(drawMode === "trend" ? "none" : "trend")}
              aria-pressed={drawMode === "trend"}
              title="Trendline — click two points (Esc to cancel)"
              aria-label="Draw trendline"
              className={cn(
                "flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors",
                drawMode === "trend"
                  ? "bg-long text-long"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <TrendingUp className="size-3.5" aria-hidden="true" />
              Trend
            </button>
            <button
              type="button"
              onClick={clearDrawings}
              disabled={drawings.length === 0}
              title="Clear all drawings (stored per timeframe)"
              aria-label="Clear drawings"
              className="flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
            >
              <Eraser className="size-3.5" aria-hidden="true" />
              Clear
            </button>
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

      {/* Drawing hint */}
      {drawMode !== "none" && (
        <div className="flex items-center gap-1.5 border-b border-border bg-background/60 px-3 py-1.5 text-[11px] text-muted-foreground">
          <Pencil className="size-3" aria-hidden="true" />
          {drawMode === "hline"
            ? "Click anywhere on the chart to place a horizontal line — Esc to cancel"
            : trendPending
              ? "Click the second point to finish the trendline — Esc to cancel"
              : "Click the first point of the trendline — Esc to cancel"}
        </div>
      )}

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
