"use client";

// ====== Interactive candlestick chart + full drawing engine ======
//
// Chart: TradingView Lightweight Charts v5, fed by the project's real kline
// chain (Bybit -> OKX -> Binance). No demo data — when all providers fail an
// honest unavailable state is shown.
//
// Drawings:
//   - stored as {time, price} anchors (NOT screen pixels) — they stay glued
//     to market levels across zoom, scroll, resize and timeframe switches.
//   - one attached series primitive renders every drawing each frame
//     (official plugin pattern; requestUpdate() is called on state changes).
//   - stored per SYMBOL (all timeframes in one store, each drawing carries
//     its capture timeframe). Higher-timeframe drawings remain visible on
//     lower timeframes (rank(tf) >= rank(current)); legacy per-TF storage is
//     migrated once.
//   - autosaved to localStorage (debounced); named templates supported.
//   - edit: click to select, drag to move (whole shape or a single anchor),
//     Delete removes, L locks, H hides; Ctrl+Z / Ctrl+Y undo-redo.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  type SeriesAttachedParameter,
  type MouseEventParams,
  type Logical,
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
  Move,
  Undo2,
  Redo2,
  Type as TypeIcon,
  Ruler,
  MoveVertical,
  MoveUpRight,
  Square,
  SlidersHorizontal,
  Trash2,
  Eye,
  EyeOff,
  Lock,
  LockOpen,
  Save,
  FolderOpen,
  ArrowUpRight,
  ArrowDownRight,
  MousePointer2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { api, ApiError } from "@/lib/api";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";

// Theme colors (match globals.css: long=turquoise, short=red; concrete sRGB
// strings are required on canvas).
const UP_COLOR = "#3ecfae";
const DOWN_COLOR = "#ea5550";

const PALETTE = [
  "#3ecfae", // teal (long)
  "#ea5550", // red (short)
  "#f59e0b", // amber
  "#60a5fa", // blue
  "#a78bfa", // violet
  "#cbd5e1", // light gray
];

type Tf = "15" | "60" | "240" | "D" | "W";
const TF_LABEL: Record<Tf, string> = {
  "15": "15m",
  "60": "1h",
  "240": "4h",
  D: "1D",
  W: "1W",
};
const TFS: Tf[] = ["15", "60", "240", "D", "W"];
const TF_RANK: Record<Tf, number> = { "15": 1, "60": 2, "240": 3, D: 4, W: 5 };

interface Candle {
  time: number; // unix ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface HoverInfo {
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  time: number;
}

// ====== Drawing model ======

type ToolType =
  | "cursor" // select/move (default, not persisted)
  | "hline"
  | "vline"
  | "trend"
  | "ray"
  | "rect"
  | "channel"
  | "fib"
  | "fibext"
  | "text"
  | "measure"
  | "long"
  | "short";

interface DrawPoint {
  time: number; // unix seconds (aligned to bar opens)
  price: number;
}

interface Drawing {
  id: string;
  type: Exclude<ToolType, "cursor">;
  tf: Tf; // capture timeframe (drives cross-TF visibility)
  points: DrawPoint[];
  color: string;
  width: number; // 1..3
  locked?: boolean;
  hidden?: boolean;
  text?: string;
}

const TOOL_POINTS: Record<Exclude<ToolType, "cursor">, number> = {
  hline: 1,
  vline: 1,
  text: 1,
  trend: 2,
  ray: 2,
  rect: 2,
  fib: 2,
  fibext: 2,
  measure: 2,
  channel: 3,
  long: 3,
  short: 3,
};

const TOOL_DEFAULT_COLOR: Record<Exclude<ToolType, "cursor">, string> = {
  hline: PALETTE[3],
  vline: PALETTE[5],
  text: PALETTE[2],
  trend: PALETTE[0],
  ray: PALETTE[0],
  rect: PALETTE[2],
  channel: PALETTE[4],
  fib: PALETTE[4],
  fibext: PALETTE[4],
  measure: PALETTE[5],
  long: PALETTE[0],
  short: PALETTE[1],
};

const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FIBEXT_LEVELS = [0, 0.382, 0.618, 1, 1.618, 2.618];

const TOOL_HINT: Record<ToolType, string> = {
  cursor: "",
  hline: "Click to place a horizontal price line",
  vline: "Click to place a vertical time line",
  trend: "Click the first point, then the second",
  ray: "Click the anchor, then the direction point (extends to the edge)",
  rect: "Click two opposite corners of the zone",
  channel: "Click two points of the main line, then a third for the width",
  fib: "Click the swing start, then the swing end",
  fibext: "Click the start, then the end (levels project beyond it)",
  text: "Click where the note should go",
  measure: "Click the start, then the end — summary is shown and the tool clears itself",
  long: "Long tool: click ENTRY, then STOP, then TARGET",
  short: "Short tool: click ENTRY, then STOP, then TARGET",
};

// ====== Storage (v2: one store per symbol; legacy per-TF keys migrated) ======

function drawStoreKey(symbol: string): string {
  return `mp-draw2-${symbol.toUpperCase()}`;
}

function newDrawId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `d-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function validPoints(d: unknown, need: number): boolean {
  const pts = (d as { points?: unknown }).points;
  if (!Array.isArray(pts) || pts.length < need) return false;
  return pts.every(
    (p) =>
      !!p &&
      typeof (p as DrawPoint).time === "number" &&
      Number.isFinite((p as DrawPoint).time) &&
      typeof (p as DrawPoint).price === "number" &&
      Number.isFinite((p as DrawPoint).price) &&
      (p as DrawPoint).price > 0,
  );
}

function sanitize(items: unknown): Drawing[] {
  if (!Array.isArray(items)) return [];
  const out: Drawing[] = [];
  for (const it of items) {
    const d = it as Partial<Drawing>;
    if (!d || typeof d.id !== "string") continue;
    const type = d.type as Exclude<ToolType, "cursor">;
    if (!(type in TOOL_POINTS)) continue;
    if (!validPoints({ points: d.points }, TOOL_POINTS[type])) continue;
    if ((d.tf as Tf) in TF_RANK === false) continue;
    out.push({
      id: d.id,
      type,
      tf: d.tf as Tf,
      points: d.points as DrawPoint[],
      color: typeof d.color === "string" ? d.color : TOOL_DEFAULT_COLOR[type],
      width: typeof d.width === "number" && d.width >= 1 && d.width <= 3 ? d.width : 1,
      locked: Boolean(d.locked),
      hidden: Boolean(d.hidden),
      text: typeof d.text === "string" ? d.text : undefined,
    });
  }
  return out;
}

function loadAllDrawings(symbol: string): Drawing[] {
  if (typeof window === "undefined") return [];
  const sym = symbol.toUpperCase();
  try {
    const raw = window.localStorage.getItem(drawStoreKey(sym));
    if (raw) {
      const parsed = JSON.parse(raw) as { items?: unknown };
      return sanitize(parsed?.items);
    }
    // Legacy migration: mp-draw-SYM-TF (hline/trend only, no ids/styles).
    const legacy: Drawing[] = [];
    for (const tf of TFS) {
      const old = window.localStorage.getItem(`mp-draw-${sym}-${tf}`);
      if (!old) continue;
      try {
        const arr = JSON.parse(old) as Array<{ type?: string; points?: DrawPoint[] }>;
        for (const o of arr) {
          const type = o?.type === "hline" || o?.type === "trend" ? o.type : null;
          if (!type || !Array.isArray(o.points)) continue;
          legacy.push({
            id: newDrawId(),
            type,
            tf,
            points: o.points,
            color: TOOL_DEFAULT_COLOR[type],
            width: 1,
          });
        }
        window.localStorage.removeItem(`mp-draw-${sym}-${tf}`);
      } catch {
        /* skip broken legacy entry */
      }
    }
    if (legacy.length > 0) {
      saveAllDrawings(sym, legacy);
    }
    return sanitize(legacy);
  } catch {
    return [];
  }
}

function saveAllDrawings(symbol: string, items: Drawing[]): void {
  try {
    window.localStorage.setItem(
      drawStoreKey(symbol),
      JSON.stringify({ version: 2, items: items.filter((d) => d.type !== "measure") }),
    );
  } catch {
    /* storage unavailable — drawings stay session-only */
  }
}

// ====== Geometry helpers ======

interface Px {
  x: number | null;
  y: number | null;
}

function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

interface FrameCtx {
  series: ISeriesApi<"Candlestick">;
  ts: ReturnType<IChartApi["timeScale"]>;
  width: number;
  height: number;
  firstBarTime: number;
  barSec: number;
}

function toPx(d: DrawPoint, f: FrameCtx): Px {
  const idx = f.ts.timeToIndex(d.time as UTCTimestamp, true);
  const x = idx != null ? f.ts.logicalToCoordinate(idx as unknown as Logical) : null;
  const y = f.series.priceToCoordinate(d.price);
  return { x, y };
}

/** Screen point -> drawing anchor (bar-aligned time + price). */
function capturePoint(
  x: number,
  y: number,
  f: FrameCtx,
): DrawPoint | null {
  const price = f.series.coordinateToPrice(y);
  if (price == null || !Number.isFinite(price) || price <= 0) return null;
  const logical = f.ts.coordinateToLogical(x);
  if (logical == null) return null;
  const time = f.firstBarTime + Math.round(Number(logical)) * f.barSec;
  if (!Number.isFinite(time)) return null;
  return { time, price };
}

// ====== The single drawing-layer primitive ======

interface LayerState {
  drawings: Drawing[];
  selectedId: string | null;
  mode: ToolType;
  pending: DrawPoint[]; // anchors captured so far for the armed tool
  hover: DrawPoint | null; // live crosshair anchor for previews
}

class DrawLayer implements ISeriesPrimitive {
  private _requestUpdate: (() => void) | null = null;
  constructor(
    private readonly _getFrame: () => FrameCtx | null,
    private readonly _getState: () => LayerState,
  ) {}

  attached(param: SeriesAttachedParameter<Time>): void {
    this._requestUpdate = param.requestUpdate;
  }
  detached(): void {
    this._requestUpdate = null;
  }
  requestUpdate(): void {
    this._requestUpdate?.();
  }

  paneViews(): IPrimitivePaneView[] {
    return [new LayerPaneView(this._getFrame, this._getState)];
  }
}

class LayerPaneView implements IPrimitivePaneView {
  constructor(
    private readonly _getFrame: () => FrameCtx | null,
    private readonly _getState: () => LayerState,
  ) {}
  renderer(): IPrimitivePaneRenderer {
    return new LayerRenderer(this._getFrame, this._getState);
  }
}

const ALPHA = (hex: string, a: string) => `${hex}${a}`;

class LayerRenderer implements IPrimitivePaneRenderer {
  constructor(
    private readonly _getFrame: () => FrameCtx | null,
    private readonly _getState: () => LayerState,
  ) {}

  draw(target: CanvasRenderingTarget2D): void {
    const frame = this._getFrame();
    const state = this._getState();
    if (!frame) return;

    target.useMediaCoordinateSpace((scope) => {
      const ctx = scope.context;
      const W = scope.mediaSize.width;
      const H = scope.mediaSize.height;
      frame.width = W;
      frame.height = H;
      ctx.save();
      ctx.font = "10px ui-monospace, monospace";

      const curRank = TF_RANK[curTfValue] ?? 2;

      const visible = state.drawings.filter(
        (d) =>
          !d.hidden &&
          d.type !== "measure" &&
          TF_RANK[d.tf] >= curRank,
      );

      for (const d of visible) {
        const pts = d.points.map((p) => toPx(p, frame));
        const selected = d.id === state.selectedId;
        ctx.save();
        ctx.lineWidth = d.width;
        ctx.strokeStyle = d.color;
        ctx.fillStyle = d.color;
        this.drawOne(ctx, frame, d, pts, W, H);
        if (selected) {
          ctx.fillStyle = "#ffffff";
          ctx.strokeStyle = d.color;
          ctx.lineWidth = 1.5;
          for (const p of pts) {
            if (p.x == null || p.y == null) continue;
            ctx.beginPath();
            ctx.rect(p.x - 3.5, p.y - 3.5, 7, 7);
            ctx.fill();
            ctx.stroke();
          }
          if (d.locked) {
            ctx.font = "bold 10px ui-monospace, monospace";
            ctx.fillStyle = PALETTE[5];
            ctx.fillText("LOCKED", 6, 12);
            ctx.font = "10px ui-monospace, monospace";
          }
        }
        ctx.restore();
      }

      // Pending-tool preview (ghost of the shape being captured).
      const need = state.mode !== "cursor" ? TOOL_POINTS[state.mode] : 0;
      if (need > 0 && state.hover) {
        const pts = [...state.pending, state.hover].map((p) => toPx(p, frame));
        const ghost: Drawing = {
          id: "__ghost",
          type: state.mode as Exclude<ToolType, "cursor">,
          tf: curTfValue,
          points: state.pending.concat(state.hover),
          color: TOOL_DEFAULT_COLOR[state.mode as Exclude<ToolType, "cursor">],
          width: 1,
        };
        ctx.save();
        ctx.globalAlpha = 0.55;
        ctx.setLineDash([4, 3]);
        this.drawOne(ctx, frame, ghost, pts, W, H);
        ctx.restore();
      } else if (need === 1 && state.hover) {
        // crosshair point marker for 1-click tools
        const p = toPx(state.hover, frame);
        if (p.x != null && p.y != null) {
          ctx.save();
          ctx.strokeStyle = PALETTE[5];
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(p.x, 0);
          ctx.lineTo(p.x, H);
          ctx.moveTo(0, p.y);
          ctx.lineTo(W, p.y);
          ctx.stroke();
          ctx.restore();
        }
      }
      ctx.restore();
    });
  }

  private drawOne(
    ctx: CanvasRenderingContext2D,
    f: FrameCtx,
    d: Drawing,
    pts: Px[],
    W: number,
    H: number,
  ): void {
    const ready = pts.every((p) => p.x != null && p.y != null);
    const label = (x: number, y: number, text: string, color: string) => {
      ctx.font = "10px ui-monospace, monospace";
      const w = ctx.measureText(text).width + 8;
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = "rgba(15, 19, 26, 0.9)";
      ctx.fillRect(x, y - 8, w, 16);
      ctx.fillStyle = color;
      ctx.fillText(text, x + 4, y + 3.5);
      ctx.globalAlpha = 1;
      ctx.font = "10px ui-monospace, monospace";
    };

    switch (d.type) {
      case "hline": {
        if (pts[0]?.y == null) return;
        const y = pts[0].y as number;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
        label(W - 70, y, fmtPrice(d.points[0].price), d.color);
        return;
      }
      case "vline": {
        if (pts[0]?.x == null) return;
        const x = pts[0].x as number;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, H);
        ctx.stroke();
        return;
      }
      case "trend": {
        if (!ready) return;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(pts[0].x as number, pts[0].y as number);
        ctx.lineTo(pts[1].x as number, pts[1].y as number);
        ctx.stroke();
        return;
      }
      case "ray": {
        if (!ready) return;
        const [a, b] = pts as { x: number; y: number }[];
        // Extend from a through b to the canvas edge.
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        let tMax = Infinity;
        if (dx !== 0) tMax = Math.min(tMax, (dx > 0 ? W - a.x : 0 - a.x) / dx);
        if (dy !== 0) tMax = Math.min(tMax, (dy > 0 ? H - a.y : 0 - a.y) / dy);
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(a.x + dx * tMax, a.y + dy * tMax);
        ctx.stroke();
        return;
      }
      case "rect": {
        if (!ready) return;
        const [a, b] = pts as { x: number; y: number }[];
        const x = Math.min(a.x, b.x);
        const y = Math.min(a.y, b.y);
        const w = Math.abs(b.x - a.x);
        const h = Math.abs(b.y - a.y);
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.14;
        ctx.fillRect(x, y, w, h);
        ctx.globalAlpha = 1;
        ctx.strokeRect(x, y, w, h);
        return;
      }
      case "channel": {
        if (pts.length < 3 || !ready) return;
        const [a, b, c] = pts as { x: number; y: number }[];
        // Offset vector: c minus its projection onto ab.
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len2 = dx * dx + dy * dy || 1;
        const t = ((c.x - a.x) * dx + (c.y - a.y) * dy) / len2;
        const projX = a.x + t * dx;
        const projY = a.y + t * dy;
        const ox = c.x - projX;
        const oy = c.y - projY;
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.12;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.lineTo(b.x + ox, b.y + oy);
        ctx.lineTo(a.x + ox, a.y + oy);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.moveTo(a.x + ox, a.y + oy);
        ctx.lineTo(b.x + ox, b.y + oy);
        ctx.stroke();
        return;
      }
      case "fib":
      case "fibext": {
        if (!ready) return;
        const [a, b] = pts as { x: number; y: number }[];
        const p0 = d.points[0].price;
        const p1 = d.points[1].price;
        const levels = d.type === "fib" ? FIB_LEVELS : FIBEXT_LEVELS;
        const xMin = Math.min(a.x, b.x);
        const xMax =
          d.type === "fib"
            ? Math.max(a.x, b.x)
            : Math.max(a.x, b.x) + Math.abs(b.x - a.x);
        ctx.setLineDash([]);
        for (let i = 0; i < levels.length; i++) {
          const L = levels[i];
          const price =
            d.type === "fib" ? p0 + (p1 - p0) * L : p1 + (p1 - p0) * L;
          const y = f.series.priceToCoordinate(price);
          if (y == null) continue;
          // band fill between consecutive levels
          if (i < levels.length - 1) {
            const price2 =
              d.type === "fib"
                ? p0 + (p1 - p0) * levels[i + 1]
                : p1 + (p1 - p0) * levels[i + 1];
            const y2 = f.series.priceToCoordinate(price2);
            if (y2 != null) {
              ctx.globalAlpha = 0.07;
              ctx.fillStyle = d.color;
              ctx.fillRect(xMin, Math.min(y, y2), Math.max(4, xMax - xMin), Math.abs(y2 - y));
              ctx.globalAlpha = 1;
            }
          }
          ctx.beginPath();
          ctx.moveTo(xMin, y);
          ctx.lineTo(xMax, y);
          ctx.stroke();
          label(xMin + 2, y, `${L} — ${fmtPrice(price)}`, d.color);
        }
        return;
      }
      case "text": {
        if (pts[0]?.x == null || pts[0]?.y == null) return;
        const text = d.text ?? "Note";
        label(pts[0].x as number, pts[0].y as number, text, d.color);
        return;
      }
      case "measure": {
        if (!ready) return;
        const [a, b] = pts as { x: number; y: number }[];
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.setLineDash([]);
        const p0 = d.points[0].price;
        const p1 = d.points[1].price;
        const pct = ((p1 - p0) / p0) * 100;
        const bars = Math.round(
          Math.abs(d.points[1].time - d.points[0].time) / (f.barSec || 1),
        );
        label(
          (a.x + b.x) / 2 + 8,
          (a.y + b.y) / 2,
          `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% · ${bars} bars · ${fmtPrice(p1 - p0)}`,
          pct >= 0 ? UP_COLOR : DOWN_COLOR,
        );
        return;
      }
      case "long":
      case "short": {
        if (d.points.length < 3) return;
        const entry = d.points[0].price;
        const stop = d.points[1].price;
        const target = d.points[2].price;
        const yE = f.series.priceToCoordinate(entry);
        const yS = f.series.priceToCoordinate(stop);
        const yT = f.series.priceToCoordinate(target);
        if (yE == null) return;
        const good = d.type === "long" ? UP_COLOR : DOWN_COLOR;
        const bad = d.type === "long" ? DOWN_COLOR : UP_COLOR;
        ctx.setLineDash([]);
        // target zone (entry -> target)
        if (yT != null) {
          ctx.globalAlpha = 0.15;
          ctx.fillStyle = good;
          ctx.fillRect(0, Math.min(yE, yT), W, Math.abs(yT - yE));
          ctx.globalAlpha = 1;
          label(W - 150, yT, `TARGET ${fmtPrice(target)}`, good);
        }
        // stop zone (stop -> entry)
        if (yS != null) {
          ctx.globalAlpha = 0.15;
          ctx.fillStyle = bad;
          ctx.fillRect(0, Math.min(yE, yS), W, Math.abs(yS - yE));
          ctx.globalAlpha = 1;
          label(W - 150, yS, `STOP ${fmtPrice(stop)}`, bad);
        }
        ctx.strokeStyle = PALETTE[5];
        ctx.beginPath();
        ctx.moveTo(0, yE);
        ctx.lineTo(W, yE);
        ctx.stroke();
        label(W - 150, yE, `ENTRY ${fmtPrice(entry)}`, PALETTE[5]);
        return;
      }
    }
  }
}

// The current timeframe + live drawing state live at module level (the coin
// page mounts exactly one chart) so the renderer's paint closure and the
// component's effects share the same object without passing refs around.
let curTfValue: Tf = "60";
const LIVE_STATE: LayerState = {
  drawings: [],
  selectedId: null,
  mode: "cursor",
  pending: [],
  hover: null,
};

// ====== formatting ======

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

// ====== Component ======

export function CandleChart({ symbol }: { symbol: string }) {
  const [tf, setTf] = useState<Tf>("60");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [source, setSource] = useState<string | null>(null);
  const [hover, setHover] = useState<HoverInfo | null>(null);
  // Drawings live in a ref (read by canvas handlers) mirrored into state for
  // rendering; both are updated together by setDr (never during render).
  const drawingsRef = useRef<Drawing[]>([]);
  const [drawings, setDrawingsState] = useState<Drawing[]>([]);
  const setDr = useCallback((next: Drawing[]) => {
    drawingsRef.current = next;
    LIVE_STATE.drawings = next;
    setDrawingsState(next);
  }, []);
  const [tool, setTool] = useState<ToolType>("cursor");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [defaults, setDefaults] = useState({ color: PALETTE[0], width: 1 });
  const [histLen, setHistLen] = useState(0);
  const [redoLen, setRedoLen] = useState(0);
  const [measureInfo, setMeasureInfo] = useState<string | null>(null);
  const [templates, setTemplates] = useState<string[]>([]);
  const reqId = useRef(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const layerRef = useRef<DrawLayer | null>(null);
  const frameRef = useRef<FrameCtx | null>(null);
  const pendingPtsRef = useRef<DrawPoint[]>([]);
  const draggingRef = useRef<{
    id: string;
    handleIdx: number | null;
    orig: Drawing;
    moved: boolean;
    start: DrawPoint;
  } | null>(null);
  const historyRef = useRef<Drawing[][]>([]);
  const redoRef = useRef<Drawing[][]>([]);
  const lastFitKeyRef = useRef<string>("");
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toolRef = useRef<ToolType>("cursor");
  const selectedRef = useRef<string | null>(null);
  // Handler refs: the chart subscriptions are created once, but the real
  // logic is re-assigned every render — no stale closures (audit lesson).
  const clickHandlerRef = useRef<(param: MouseEventParams) => void>(() => {});
  const pointerDownRef = useRef<(e: PointerEvent) => void>(() => {});
  const autosaveRef = useRef<() => void>(() => {});

  const userIdForDraw = symbol.toUpperCase();

  const repaint = useCallback(() => {
    layerRef.current?.requestUpdate();
  }, []);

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
      const f = frameRef.current;
      // Legend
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
      if (!f || !param.point) return;
      // Live hover anchor for previews
      const pt = capturePoint(param.point.x, param.point.y, f);
      LIVE_STATE.hover = pt;
      repaint();
      // Drag-move of the selected drawing
      const drag = draggingRef.current;
      if (drag && pt) {
        const orig = drag.orig;
        const dt = pt.time - drag.start.time;
        const dp = pt.price - drag.start.price;
        setDr(
          drawingsRef.current.map((d) => {
            if (d.id !== drag.id) return d;
            if (drag.handleIdx != null) {
              const points = d.points.map((p, i) =>
                i === drag.handleIdx
                  ? { time: orig.points[i].time + dt, price: orig.points[i].price + dp }
                  : p,
              );
              return { ...d, points };
            }
            return {
              ...d,
              points: d.points.map((p, i) => ({
                time: orig.points[i].time + dt,
                price: orig.points[i].price + dp,
              })),
            };
          }),
        );
        drag.moved = true;
      }
    });

    // Drawing-mode click handling. The real logic lives in clickHandlerRef
    // (re-assigned every render) so this one-time subscription never goes
    // stale — the classic bug the previous version suffered from.
    chart.subscribeClick((param: MouseEventParams) => {
      clickHandlerRef.current(param);
    });

    // Drag plumbing on the container (button press state is not exposed by
    // the chart's subscriptions).
    const onPointerDown = (e: PointerEvent) => {
      pointerDownRef.current(e);
    };
    const onPointerUp = () => {
      draggingRef.current = null;
      autosaveRef.current();
    };
    el.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);

    const layer = new DrawLayer(
      () => frameRef.current,
      () => LIVE_STATE,
    );
    try {
      candleSeries.attachPrimitive(layer);
      layerRef.current = layer;
    } catch {
      /* primitives unsupported — drawing tools degrade, chart still works */
    }

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volSeriesRef.current = volSeries;

    return () => {
      try {
        candleSeries.detachPrimitive(layer);
      } catch {
        /* already detached */
      }
      el.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volSeriesRef.current = null;
      layerRef.current = null;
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

    const seen = new Set<number>();
    const unique = candles.filter((c) => {
      const t = Math.floor(c.time / 1000);
      if (seen.has(t)) return false;
      seen.add(t);
      return true;
    });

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
      color: c.close >= c.open ? `${UP_COLOR}55` : `${DOWN_COLOR}55`,
    }));

    candleSeries.setData(cData);
    volSeries.setData(vData);

    // Refresh frame context (bar geometry for coordinate conversions).
    const firstBarTime = Math.floor(unique[0].time / 1000);
    const barSec =
      unique.length > 1
        ? Math.max(
            1,
            Math.floor(unique[unique.length - 1].time / 1000) - Math.floor(unique[0].time / 1000),
          ) /
          (unique.length - 1)
        : 3600;
    frameRef.current = {
      series: candleSeries,
      ts: chart.timeScale(),
      width: 0,
      height: 0,
      firstBarTime,
      barSec,
    };

    // Keep the user's viewport on background refreshes — only fit on a
    // symbol/timeframe switch.
    const key = `${symbol}:${tf}`;
    if (lastFitKeyRef.current !== key) {
      lastFitKeyRef.current = key;
      chart.timeScale().fitContent();
    }
    repaint();
  }, [candles, symbol, tf, repaint]);

  useEffect(() => {
    if (!symbol) return;
    const t = setTimeout(() => void load(tf), 0);
    return () => clearTimeout(t);
  }, [load, tf, symbol]);

  const refresh = () => void load(tf);

  // ---- drawings: load per symbol, autosave, sync to layer ----

  useEffect(() => {
    const t = setTimeout(() => {
      const items = loadAllDrawings(symbol);
      setDr(items);
      historyRef.current = [];
      redoRef.current = [];
      setHistLen(0);
      setRedoLen(0);
      pendingPtsRef.current = [];
      setPendingCount(0);
      setSelectedId(null);
      selectedRef.current = null;
    }, 0);
    return () => clearTimeout(t);
  }, [symbol]);

  // Debounced autosave (excluding transient measure drawings).
  const autosaveNow = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveAllDrawings(userIdForDraw, drawingsRef.current);
    }, 250);
  }, [userIdForDraw]);

  // autosaveRef (used by the pointerup listener) also rolls back the
  // optimistic history snapshot when a drag never actually moved.
  useEffect(() => {
    autosaveRef.current = () => {
      const drag = draggingRef.current;
      if (drag && !drag.moved) {
        historyRef.current.pop();
        setHistLen(historyRef.current.length);
        return;
      }
      autosaveNow();
    };
  });

  // Sync the layer state + request a repaint after every render.
  // (Field-level updates — the object identity must stay stable because the
  // layer primitive holds a getter to it.)
  useEffect(() => {
    LIVE_STATE.drawings = drawingsRef.current;
    LIVE_STATE.selectedId = selectedId;
    LIVE_STATE.mode = tool;
    LIVE_STATE.pending = pendingPtsRef.current;
    repaint();
  });

  useEffect(() => {
    curTfValue = tf;
    repaint();
  }, [tf, repaint]);

  // ---- mutations (with history) ----

  const pushHistory = useCallback(() => {
    historyRef.current.push(JSON.parse(JSON.stringify(drawingsRef.current)) as Drawing[]);
    if (historyRef.current.length > 60) historyRef.current.shift();
    redoRef.current = [];
    setHistLen(historyRef.current.length);
    setRedoLen(0);
  }, []);

  const addDrawing = useCallback(
    (d: Drawing) => {
      pushHistory();
      setDr([...drawingsRef.current, d]);
      autosaveNow();
    },
    [pushHistory, autosaveNow, setDr],
  );

  const undo = useCallback(() => {
    const prev = historyRef.current.pop();
    if (!prev) return;
    redoRef.current.push(JSON.parse(JSON.stringify(drawingsRef.current)) as Drawing[]);
    setDr(prev);
    setSelectedId(null);
    selectedRef.current = null;
    setHistLen(historyRef.current.length);
    setRedoLen(redoRef.current.length);
    autosaveNow();
  }, [autosaveNow]);

  const redo = useCallback(() => {
    const next = redoRef.current.pop();
    if (!next) return;
    historyRef.current.push(JSON.parse(JSON.stringify(drawingsRef.current)) as Drawing[]);
    setDr(next);
    setHistLen(historyRef.current.length);
    setRedoLen(redoRef.current.length);
    autosaveNow();
  }, [autosaveNow]);

  const deleteSelected = useCallback(() => {
    const id = selectedRef.current;
    if (!id) return;
    const d = drawingsRef.current.find((x) => x.id === id);
    if (!d || d.locked) return;
    pushHistory();
    setDr(drawingsRef.current.filter((x) => x.id !== id));
    setSelectedId(null);
    selectedRef.current = null;
    autosaveNow();
  }, [pushHistory, autosaveNow, setDr]);

  const toggleSelectedFlag = useCallback(
    (flag: "locked" | "hidden") => {
      const id = selectedRef.current;
      if (!id) return;
      pushHistory();
      setDr(drawingsRef.current.map((x) => (x.id === id ? { ...x, [flag]: !x[flag] } : x)));
      autosaveNow();
    },
    [pushHistory, autosaveNow, setDr],
  );

  const applyStyle = useCallback(
    (patch: { color?: string; width?: number }) => {
      if (selectedRef.current) {
        pushHistory();
        setDr(
          drawingsRef.current.map((x) =>
            x.id === selectedRef.current ? { ...x, ...patch } : x,
          ),
        );
        autosaveNow();
      }
      setDefaults((prev) => ({ ...prev, ...patch }));
    },
    [pushHistory, autosaveNow, setDr],
  );

  const clearAllDrawings = () => {
    pushHistory();
    setDr(drawingsRef.current.filter((d) => d.type === "measure"));
    setSelectedId(null);
    selectedRef.current = null;
    saveAllDrawings(userIdForDraw, []);
  };

  const revealHidden = () => {
    pushHistory();
    setDr(drawingsRef.current.map((d) => ({ ...d, hidden: false })));
    autosaveNow();
  };

  // ---- templates ----

  const refreshTemplates = useCallback(() => {
    const names: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k?.startsWith("mp-drawtpl-")) names.push(k.slice("mp-drawtpl-".length));
    }
    setTemplates(names.sort());
  }, []);

  useEffect(() => {
    const t = setTimeout(refreshTemplates, 0);
    return () => clearTimeout(t);
  }, [refreshTemplates]);

  const saveTemplate = () => {
    const name = window.prompt("Template name:");
    if (!name?.trim()) return;
    const items = drawingsRef.current.filter((d) => d.type !== "measure");
    try {
      window.localStorage.setItem(
        `mp-drawtpl-${name.trim()}`,
        JSON.stringify({ items: items.map((d) => ({ ...d, tf })) }),
      );
      refreshTemplates();
      setMeasureInfo(`Template "${name.trim()}" saved.`);
      setTimeout(() => setMeasureInfo(null), 3000);
    } catch {
      setMeasureInfo("Could not save the template (storage full?)");
      setTimeout(() => setMeasureInfo(null), 3000);
    }
  };

  const applyTemplate = (name: string) => {
    if (!name) return;
    try {
      const raw = window.localStorage.getItem(`mp-drawtpl-${name}`);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { items?: unknown };
      const items = sanitize(parsed?.items);
      pushHistory();
      setDr(items);
      saveAllDrawings(userIdForDraw, items);
      setMeasureInfo(`Template "${name}" applied (${items.length} drawings).`);
      setTimeout(() => setMeasureInfo(null), 3000);
    } catch {
      setMeasureInfo("Could not apply that template.");
      setTimeout(() => setMeasureInfo(null), 3000);
    }
  };

  // ---- keyboard shortcuts ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      if (e.key === "Escape" && !typing) {
        toolRef.current = "cursor";
        setTool("cursor");
        pendingPtsRef.current = [];
        setPendingCount(0);
        setSelectedId(null);
        selectedRef.current = null;
        repaint();
        return;
      }
      if (typing) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
      } else if (
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "z")
      ) {
        e.preventDefault();
        redo();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedRef.current) {
          e.preventDefault();
          deleteSelected();
        }
      } else if (e.key.toLowerCase() === "l" && selectedRef.current) {
        toggleSelectedFlag("locked");
      } else if (e.key.toLowerCase() === "h" && selectedRef.current) {
        toggleSelectedFlag("hidden");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, deleteSelected, toggleSelectedFlag, repaint]);

  // ---- hit-testing ----
  function hitTest(
    x: number,
    y: number,
    f: FrameCtx,
    list: Drawing[],
  ): { id: string; handleIdx: number | null } | null {
    const curRank = TF_RANK[tf];
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i];
      if (d.hidden || d.type === "measure" || TF_RANK[d.tf] < curRank) continue;
      const pts = d.points.map((p) => toPx(p, f));
      if (pts.some((p) => p.x == null || p.y == null)) continue;
      // handles first
      for (let h = 0; h < pts.length; h++) {
        const p = pts[h] as { x: number; y: number };
        if (Math.hypot(x - p.x, y - p.y) <= 8) return { id: d.id, handleIdx: h };
      }
      switch (d.type) {
        case "hline": {
          if (Math.abs(y - (pts[0].y as number)) <= 6) return { id: d.id, handleIdx: null };
          break;
        }
        case "vline": {
          if (Math.abs(x - (pts[0].x as number)) <= 6) return { id: d.id, handleIdx: null };
          break;
        }
        case "trend": {
          if (
            distToSegment(
              x,
              y,
              pts[0].x as number,
              pts[0].y as number,
              pts[1].x as number,
              pts[1].y as number,
            ) <= 6
          )
            return { id: d.id, handleIdx: null };
          break;
        }
        case "ray": {
          const a = pts[0] as { x: number; y: number };
          const b = pts[1] as { x: number; y: number };
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          let tMax = Infinity;
          if (dx !== 0) tMax = Math.min(tMax, (dx > 0 ? (f.width || 2000) - a.x : 0 - a.x) / dx);
          if (dy !== 0) tMax = Math.min(tMax, (dy > 0 ? (f.height || 600) - a.y : 0 - a.y) / dy);
          if (
            distToSegment(x, y, a.x, a.y, a.x + dx * tMax, a.y + dy * tMax) <= 6
          )
            return { id: d.id, handleIdx: null };
          break;
        }
        case "rect": {
          const a = pts[0] as { x: number; y: number };
          const b = pts[1] as { x: number; y: number };
          const x0 = Math.min(a.x, b.x);
          const x1 = Math.max(a.x, b.x);
          const y0 = Math.min(a.y, b.y);
          const y1 = Math.max(a.y, b.y);
          if (x >= x0 - 3 && x <= x1 + 3 && y >= y0 - 3 && y <= y1 + 3)
            return { id: d.id, handleIdx: null };
          break;
        }
        case "channel": {
          if (pts.length < 3) break;
          const a = pts[0] as { x: number; y: number };
          const b = pts[1] as { x: number; y: number };
          const c = pts[2] as { x: number; y: number };
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy || 1;
          const t = ((c.x - a.x) * dx + (c.y - a.y) * dy) / len2;
          const ox = c.x - (a.x + t * dx);
          const oy = c.y - (a.y + t * dy);
          if (distToSegment(x, y, a.x, a.y, b.x, b.y) <= 6) return { id: d.id, handleIdx: null };
          if (distToSegment(x, y, a.x + ox, a.y + oy, b.x + ox, b.y + oy) <= 6)
            return { id: d.id, handleIdx: null };
          break;
        }
        case "fib":
        case "fibext": {
          const p0 = d.points[0].price;
          const p1 = d.points[1].price;
          const levels = d.type === "fib" ? FIB_LEVELS : FIBEXT_LEVELS;
          const xMin = Math.min(pts[0].x as number, pts[1].x as number);
          const xMax =
            d.type === "fib"
              ? Math.max(pts[0].x as number, pts[1].x as number)
              : Math.max(pts[0].x as number, pts[1].x as number) +
                Math.abs((pts[1].x as number) - (pts[0].x as number));
          if (x < xMin - 6 || x > xMax + 6) break;
          for (const L of levels) {
            const price = d.type === "fib" ? p0 + (p1 - p0) * L : p1 + (p1 - p0) * L;
            const ly = f.series.priceToCoordinate(price);
            if (ly != null && Math.abs(y - ly) <= 5) return { id: d.id, handleIdx: null };
          }
          break;
        }
        case "text": {
          const p = pts[0] as { x: number; y: number };
          if (x >= p.x && x <= p.x + 80 && y >= p.y - 10 && y <= p.y + 8)
            return { id: d.id, handleIdx: null };
          break;
        }
        case "long":
        case "short": {
          const entry = d.points[0].price;
          const yE = f.series.priceToCoordinate(entry);
          if (yE != null && Math.abs(y - yE) <= 6) return { id: d.id, handleIdx: null };
          break;
        }
      }
    }
    return null;
  }

  // ---- Real click + pointerdown logic, re-assigned every render so the
  // one-time chart subscriptions always see fresh state (no stale closures).
  useEffect(() => {
    clickHandlerRef.current = (param: MouseEventParams) => {
      const f = frameRef.current;
      if (!f || !param.point) return;
      const mode = toolRef.current;
      if (mode === "cursor") {
        // Selection / deselection
        const hit = hitTest(param.point.x, param.point.y, f, LIVE_STATE.drawings);
        if (hit) {
          const d = LIVE_STATE.drawings.find((x) => x.id === hit.id);
          if (d?.locked) {
            setSelectedId(null);
            selectedRef.current = null;
          } else {
            setSelectedId(hit.id);
            selectedRef.current = hit.id;
            setDefaults({ color: d?.color ?? PALETTE[0], width: d?.width ?? 1 });
          }
        } else {
          setSelectedId(null);
          selectedRef.current = null;
        }
        repaint();
        return;
      }
      const pt = capturePoint(param.point.x, param.point.y, f);
      if (!pt) return;
      const need = TOOL_POINTS[mode];
      const pending = pendingPtsRef.current;
      if (pending.length === 0) {
        pendingPtsRef.current = [pt];
        setPendingCount(1);
        repaint();
        return;
      }
      pendingPtsRef.current = [...pending, pt];
      if (pendingPtsRef.current.length < need) {
        setPendingCount(pendingPtsRef.current.length);
        repaint();
        return;
      }
      // Commit the drawing
      const points = pendingPtsRef.current;
      pendingPtsRef.current = [];
      setPendingCount(0);
      if (mode === "text") {
        const t = window.prompt("Note text:");
        if (t == null) return;
        addDrawing({
          id: newDrawId(),
          type: "text",
          tf,
          points,
          color: defaults.color,
          width: defaults.width,
          text: t.trim() || "Note",
        });
      } else if (mode === "measure") {
        const p0 = points[0].price;
        const p1 = points[1].price;
        const pct = ((p1 - p0) / p0) * 100;
        const bars = Math.round(Math.abs(points[1].time - points[0].time) / (f.barSec || 1));
        setMeasureInfo(
          `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% · ${fmtPrice(Math.abs(p1 - p0))} · ${bars} bars`,
        );
        setTimeout(() => setMeasureInfo(null), 5000);
        // transient — shown once, never persisted
        repaint();
        setTool("cursor");
        toolRef.current = "cursor";
        return;
      } else {
        addDrawing({
          id: newDrawId(),
          type: mode,
          tf,
          points,
          color:
            mode === "long" || mode === "short" ? TOOL_DEFAULT_COLOR[mode] : defaults.color,
          width: defaults.width,
        });
      }
      setTool("cursor");
      toolRef.current = "cursor";
    };

    pointerDownRef.current = (e: PointerEvent) => {
      const el = containerRef.current;
      const f = frameRef.current;
      if (!el || !f || toolRef.current !== "cursor") return;
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const hit = hitTest(x, y, f, LIVE_STATE.drawings);
      if (!hit) return;
      const d = LIVE_STATE.drawings.find((z) => z.id === hit.id);
      if (!d || d.locked) return;
      const startPt = capturePoint(x, y, f);
      if (!startPt) return;
      draggingRef.current = {
        id: d.id,
        handleIdx: hit.handleIdx,
        orig: JSON.parse(JSON.stringify(d)) as Drawing,
        moved: false,
        start: startPt,
      };
      historyRef.current.push(
        JSON.parse(JSON.stringify(LIVE_STATE.drawings)) as Drawing[],
      );
      setHistLen(historyRef.current.length);
      redoRef.current = [];
      setRedoLen(0);
    };
  });

  const setToolSafe = (t: ToolType) => {
    toolRef.current = t;
    pendingPtsRef.current = [];
    setPendingCount(0);
    setTool(t);
    if (t !== "cursor") {
      setSelectedId(null);
      selectedRef.current = null;
    }
    repaint();
  };

  const selected = selectedId ? drawings.find((d) => d.id === selectedId) ?? null : null;
  const hiddenCount = drawings.filter((d) => d.hidden).length;
  const visibleCount = drawings.filter((d) => !d.hidden && d.type !== "measure").length;

  // Legend: hovered candle, else the latest one.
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

  const TOOLS: { key: ToolType; label: string; icon: React.ReactNode }[] = [
    { key: "cursor", label: "Select / move", icon: <MousePointer2 className="size-3.5" /> },
    { key: "hline", label: "Horizontal line", icon: <Minus className="size-3.5" /> },
    { key: "vline", label: "Vertical line", icon: <MoveVertical className="size-3.5" /> },
    { key: "trend", label: "Trendline", icon: <TrendingUp className="size-3.5" /> },
    { key: "ray", label: "Ray", icon: <MoveUpRight className="size-3.5" /> },
    { key: "rect", label: "Rectangle / price zone", icon: <Square className="size-3.5" /> },
    { key: "channel", label: "Parallel channel", icon: <SlidersHorizontal className="size-3.5" /> },
    { key: "fib", label: "Fibonacci retracement", icon: <Pencil className="size-3.5" /> },
    { key: "fibext", label: "Fibonacci extension", icon: <Pencil className="size-3.5" /> },
    { key: "text", label: "Text note", icon: <TypeIcon className="size-3.5" /> },
    { key: "measure", label: "Measure", icon: <Ruler className="size-3.5" /> },
    { key: "long", label: "Long position", icon: <ArrowUpRight className="size-3.5" /> },
    { key: "short", label: "Short position", icon: <ArrowDownRight className="size-3.5" /> },
  ];

  return (
    <div className="rounded-lg border border-border bg-card">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex items-center gap-2">
          <CandlestickChart className="size-4 text-muted-foreground" aria-hidden="true" />
          <span className="text-sm font-semibold">{symbol}/USDT Chart</span>
          {source && (
            <span className="hidden rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground sm:inline">
              {source}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-md border border-border bg-background p-0.5">
            {TFS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => {
                  setTf(t);
                  setHover(null);
                }}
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
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* Drawing toolbar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-background/40 px-3 py-2">
        {TOOLS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setToolSafe(t.key)}
            aria-pressed={tool === t.key}
            title={t.label}
            aria-label={t.label}
            className={cn(
              "flex h-8 min-w-8 items-center justify-center gap-1 rounded px-2 text-xs font-medium transition-colors",
              tool === t.key
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            {t.icon}
            {t.key !== "cursor" && t.key !== "measure" && (
              <span className="hidden lg:inline">{t.label.split(" ")[0]}</span>
            )}
          </button>
        ))}

        <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />

        {/* Undo / redo */}
        <button
          type="button"
          onClick={undo}
          disabled={histLen === 0}
          title="Undo (Ctrl+Z)"
          aria-label="Undo"
          className="flex h-8 w-8 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
        >
          <Undo2 className="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={redo}
          disabled={redoLen === 0}
          title="Redo (Ctrl+Y)"
          aria-label="Redo"
          className="flex h-8 w-8 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
        >
          <Redo2 className="size-3.5" aria-hidden="true" />
        </button>

        {/* Style: color + width (applies to the selection or the next drawing) */}
        <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
        {PALETTE.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => applyStyle({ color: c })}
            aria-label={`Set color ${c}`}
            title={selected ? "Color of the selected drawing" : "Color for new drawings"}
            className={cn(
              "size-5 rounded-full border-2 transition-transform",
              defaults.color === c ? "scale-110 border-foreground" : "border-transparent",
            )}
            style={{ backgroundColor: c }}
          />
        ))}
        {[1, 2, 3].map((w) => (
          <button
            key={w}
            type="button"
            onClick={() => applyStyle({ width: w })}
            aria-label={`Line width ${w}`}
            title="Line width"
            className={cn(
              "flex h-8 w-7 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground",
              defaults.width === w && "bg-accent text-foreground",
            )}
          >
            <span
              className="block rounded-full bg-current"
              style={{ height: w + 1, width: w * 4 + 4 }}
            />
          </button>
        ))}

        {/* Selection actions */}
        {selected && (
          <>
            <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
            <button
              type="button"
              onClick={() => toggleSelectedFlag("locked")}
              title="Lock/unlock (L)"
              aria-label="Toggle lock"
              className="flex h-8 w-8 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {selected.locked ? (
                <Lock className="size-3.5 text-amber-400" aria-hidden="true" />
              ) : (
                <LockOpen className="size-3.5" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={() => toggleSelectedFlag("hidden")}
              title="Hide (H) — reveal all with the eye button"
              aria-label="Toggle hide"
              className="flex h-8 w-8 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <EyeOff className="size-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={deleteSelected}
              title="Delete (Del)"
              aria-label="Delete selected drawing"
              className="flex h-8 w-8 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-short"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </button>
          </>
        )}

        {hiddenCount > 0 && (
          <button
            type="button"
            onClick={revealHidden}
            title={`${hiddenCount} hidden drawing(s) — reveal all`}
            className="flex h-8 items-center justify-center gap-1 rounded px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Eye className="size-3.5" aria-hidden="true" />
            {hiddenCount}
          </button>
        )}

        <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />

        {/* Templates */}
        <button
          type="button"
          onClick={saveTemplate}
          disabled={visibleCount === 0}
          title="Save the current drawings as a template"
          aria-label="Save drawing template"
          className="flex h-8 w-8 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
        >
          <Save className="size-3.5" aria-hidden="true" />
        </button>
        <select
          value=""
          onChange={(e) => applyTemplate(e.target.value)}
          aria-label="Apply drawing template"
          title="Apply a saved template to this chart"
          className="h-8 rounded-md border border-border bg-background px-1.5 text-xs text-muted-foreground"
        >
          <option value="">Templates…</option>
          {templates.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>

        <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
        <button
          type="button"
          onClick={clearAllDrawings}
          disabled={visibleCount === 0}
          title="Clear all drawings on this symbol"
          aria-label="Clear drawings"
          className="flex h-8 items-center justify-center gap-1 rounded px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
        >
          <Eraser className="size-3.5" aria-hidden="true" />
          Clear
        </button>
      </div>

      {/* Drawing hint */}
      {(tool !== "cursor" || pendingCount > 0 || selected || measureInfo) && (
        <div className="flex items-center gap-1.5 border-b border-border bg-background/60 px-3 py-1.5 text-[11px] text-muted-foreground">
          {measureInfo ? (
            <span className="font-mono text-foreground">{measureInfo}</span>
          ) : tool !== "cursor" ? (
            <>
              <Pencil className="size-3" aria-hidden="true" />
              {TOOL_HINT[tool]}
              {pendingCount > 0 && ` (${pendingCount}/${TOOL_POINTS[tool as Exclude<ToolType, "cursor">]})`}
              {" — Esc to cancel"}
            </>
          ) : selected ? (
            <>
              <Move className="size-3" aria-hidden="true" />
              Selected — drag to move (or drag a handle), Del to delete, L lock, H hide
            </>
          ) : null}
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

      {/* Chart body */}
      <div className="relative h-[420px] w-full px-1 pb-1">
        <div
          ref={containerRef}
          className={cn("h-full w-full", (loading || error || candles.length === 0) && "invisible")}
        />
        {loading && <Skeleton className="absolute inset-2 rounded-md" />}
        {!loading && error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
            <CandlestickChart className="size-8 text-muted-foreground/50" aria-hidden="true" />
            <p className="text-sm font-medium text-muted-foreground">Chart data unavailable</p>
            <p className="max-w-sm text-xs text-muted-foreground/80">{error}</p>
            <Button variant="outline" size="sm" onClick={refresh} className="mt-1">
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
