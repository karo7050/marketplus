// ====== Pure technical indicator functions (zero dependencies) ======
//
// Honesty rules (mirrors scanner-data.ts):
// - Every function returns `null` when there is not enough data to compute
//   the value truthfully. We NEVER fabricate placeholder numbers.
// - Series functions (ema/sma) mark the warm-up region with NaN instead of
//   inventing values; consumers must only read indices >= period - 1.
// - Implemented indicators:
//     ema        — exponential moving average (SMA-seeded, standard alpha = 2/(p+1))
//     sma        — simple moving average series
//     rsi        — Wilder's RSI (period-smoothed gains/losses)
//     macd       — MACD(fast,slow,signal): EMA fast - EMA slow, signal = EMA of MACD
//     adx        — Wilder ADX with +DI / -DI (sum-smoothed, DX smoothed over period)
//     atr        — Wilder ATR (true range, period-smoothed)
//     atrPct     — ATR as a percentage of the last close
//     vwap       — session VWAP anchored to the UTC day boundary
//     bollinger  — Bollinger bands (population stddev over the window)

export interface Candle {
  /** Bar open time (unix ms; unix seconds are normalized by consumers). */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function candleValid(c: Candle): boolean {
  return (
    finite(c.time) &&
    finite(c.open) &&
    finite(c.high) &&
    finite(c.low) &&
    finite(c.close) &&
    finite(c.volume)
  );
}

/**
 * Exponential moving average series.
 * Seeds with the SMA of the first `period` values at index period-1
 * (standard convention); warm-up indices before that are NaN.
 * Returns null when values.length < period or any value is non-finite.
 */
export function ema(values: number[], period: number): number[] | null {
  if (!finite(period) || period < 1 || values.length < period) return null;
  if (!values.every(finite)) return null;
  const alpha = 2 / (period + 1);
  const out: number[] = new Array(values.length).fill(NaN);
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i];
  seed /= period;
  out[period - 1] = seed;
  for (let i = period; i < values.length; i++) {
    out[i] = alpha * values[i] + (1 - alpha) * out[i - 1];
  }
  return out;
}

/**
 * Simple moving average series. Warm-up indices (0..period-2) are NaN.
 * Returns null when values.length < period or any value is non-finite.
 */
export function sma(values: number[], period: number): number[] | null {
  if (!finite(period) || period < 1 || values.length < period) return null;
  if (!values.every(finite)) return null;
  const out: number[] = new Array(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/**
 * Wilder's RSI — returns the LAST value only (number|null).
 * Classic smoothing: first average over `period` changes, then
 * avg = (prevAvg * (period - 1) + current) / period.
 * Returns null when values.length < period + 1 or the series is flat
 * (zero gains AND zero losses — RSI is mathematically undefined there).
 */
export function rsi(values: number[], period = 14): number | null {
  if (!finite(period) || period < 1 || values.length < period + 1) return null;
  if (!values.every(finite)) return null;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d > 0) avgGain += d;
    else avgLoss -= d;
  }
  avgGain /= period;
  avgLoss /= period;
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    avgGain = (avgGain * (period - 1) + (d > 0 ? d : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (d < 0 ? -d : 0)) / period;
  }
  if (avgLoss === 0) return avgGain === 0 ? null : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

/**
 * MACD(fast=12, slow=26, signal=9) — last value only.
 * MACD line = EMA(fast) - EMA(slow); signal = EMA(signal) of the MACD line;
 * hist = MACD - signal. Returns null on insufficient data
 * (needs at least slow - 1 + signal values).
 */
export function macd(
  values: number[],
  fast = 12,
  slow = 26,
  signalPeriod = 9,
): { value: number; signal: number; hist: number } | null {
  if (!finite(fast) || !finite(slow) || !finite(signalPeriod)) return null;
  if (fast < 1 || slow < 2 || signalPeriod < 1 || fast >= slow) return null;
  if (values.length < slow - 1 + signalPeriod) return null;
  const emaFast = ema(values, fast);
  const emaSlow = ema(values, slow);
  if (!emaFast || !emaSlow) return null;
  const macdLine: number[] = [];
  for (let i = slow - 1; i < values.length; i++) {
    macdLine.push(emaFast[i] - emaSlow[i]);
  }
  const signalLine = ema(macdLine, signalPeriod);
  if (!signalLine) return null;
  const last = macdLine.length - 1;
  const value = macdLine[last];
  const signal = signalLine[last];
  if (!finite(value) || !finite(signal)) return null;
  return { value, signal, hist: value - signal };
}

/**
 * Wilder ADX with +DI / -DI — returns the LAST ADX value only.
 * True range + directional movement are sum-smoothed over `period`
 * (Wilder: next = prev - prev/period + current), DX is derived from
 * +DI/-DI and ADX is the period-smoothed DX. Requires >= 2*period candles.
 */
export function adx(candles: Candle[], period = 14): number | null {
  if (!finite(period) || period < 2 || candles.length < period * 2) return null;
  if (!candles.every(candleValid)) return null;
  const n = candles.length;
  const tr: number[] = new Array(n).fill(0);
  const plusDM: number[] = new Array(n).fill(0);
  const minusDM: number[] = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    tr[i] = Math.max(
      c.high - c.low,
      Math.abs(c.high - p.close),
      Math.abs(c.low - p.close),
    );
    const upMove = c.high - p.high;
    const downMove = p.low - c.low;
    plusDM[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    minusDM[i] = downMove > upMove && downMove > 0 ? downMove : 0;
  }
  let sumTR = 0;
  let sumPlus = 0;
  let sumMinus = 0;
  for (let i = 1; i <= period; i++) {
    sumTR += tr[i];
    sumPlus += plusDM[i];
    sumMinus += minusDM[i];
  }
  const dxs: number[] = [];
  const pushDx = () => {
    const pdi = sumTR > 0 ? (100 * sumPlus) / sumTR : 0;
    const mdi = sumTR > 0 ? (100 * sumMinus) / sumTR : 0;
    const denom = pdi + mdi;
    dxs.push(denom > 0 ? (100 * Math.abs(pdi - mdi)) / denom : 0);
  };
  pushDx(); // candle index `period`
  for (let i = period + 1; i < n; i++) {
    sumTR = sumTR - sumTR / period + tr[i];
    sumPlus = sumPlus - sumPlus / period + plusDM[i];
    sumMinus = sumMinus - sumMinus / period + minusDM[i];
    pushDx();
  }
  if (dxs.length < period) return null;
  let adxVal = 0;
  for (let i = 0; i < period; i++) adxVal += dxs[i];
  adxVal /= period;
  for (let i = period; i < dxs.length; i++) {
    adxVal = (adxVal * (period - 1) + dxs[i]) / period;
  }
  return finite(adxVal) ? adxVal : null;
}

/**
 * Wilder ATR — returns the LAST value only. True range seeded with the SMA
 * of the first `period` true ranges, then Wilder-smoothed.
 * Requires >= period + 1 candles.
 */
export function atr(candles: Candle[], period = 14): number | null {
  if (!finite(period) || period < 1 || candles.length < period + 1) return null;
  if (!candles.every(candleValid)) return null;
  const n = candles.length;
  const tr: number[] = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    tr[i] = Math.max(
      c.high - c.low,
      Math.abs(c.high - p.close),
      Math.abs(c.low - p.close),
    );
  }
  let val = 0;
  for (let i = 1; i <= period; i++) val += tr[i];
  val /= period;
  for (let i = period + 1; i < n; i++) {
    val = (val * (period - 1) + tr[i]) / period;
  }
  return finite(val) ? val : null;
}

/** ATR as a percentage of the last close: atr / lastClose * 100. */
export function atrPct(candles: Candle[], period = 14): number | null {
  const a = atr(candles, period);
  if (a == null) return null;
  const last = candles[candles.length - 1];
  if (!last || !finite(last.close) || last.close <= 0) return null;
  return (a / last.close) * 100;
}

/**
 * Session VWAP anchored to the UTC day boundary — cumulative
 * sum(typicalPrice * volume) / sum(volume), reset whenever the candle's
 * UTC day changes. Returns the CURRENT session's VWAP (last value),
 * null when the session has zero volume so far.
 */
export function vwap(candles: Candle[]): number | null {
  if (candles.length === 0) return null;
  if (!candles.every(candleValid)) return null;
  const DAY_MS = 86_400_000;
  let day = -1;
  let cumPV = 0;
  let cumV = 0;
  let last: number | null = null;
  for (const c of candles) {
    // Normalize unix seconds to ms defensively.
    const t = c.time < 1e11 ? c.time * 1000 : c.time;
    const d = Math.floor(t / DAY_MS);
    if (d !== day) {
      day = d;
      cumPV = 0;
      cumV = 0;
    }
    const typical = (c.high + c.low + c.close) / 3;
    cumPV += typical * c.volume;
    cumV += c.volume;
    last = cumV > 0 ? cumPV / cumV : null;
  }
  return finite(last) ? last : null;
}

/**
 * Bollinger bands — last value only. mid = SMA(period), upper/lower =
 * mid ± mult * population standard deviation over the window.
 * Returns null when values.length < period.
 */
export function bollinger(
  values: number[],
  period = 20,
  mult = 2,
): { upper: number; mid: number; lower: number } | null {
  if (!finite(period) || !finite(mult) || period < 2 || values.length < period) {
    return null;
  }
  if (!values.every(finite)) return null;
  const window = values.slice(values.length - period);
  let sum = 0;
  for (const v of window) sum += v;
  const mid = sum / period;
  let sq = 0;
  for (const v of window) sq += (v - mid) * (v - mid);
  const sd = Math.sqrt(sq / period);
  const upper = mid + mult * sd;
  const lower = mid - mult * sd;
  return { upper, mid, lower };
}
