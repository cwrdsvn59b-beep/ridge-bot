import { mean, stdev } from "./math";
import type { Candle } from "./types";

export function closes(candles: Candle[]): number[] {
  return candles.map((c) => c.c);
}

export function sma(values: number[], period: number): number | null {
  if (values.length < period) return null;
  return mean(values.slice(-period));
}

export function emaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev = values[0]!;
  for (const v of values) {
    prev = v * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

export function lastEma(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const s = emaSeries(values, period);
  return s[s.length - 1] ?? null;
}

export function rsi(values: number[], period = 14): number | null {
  if (values.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i]! - values[i - 1]!;
    if (d >= 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i]! - values[i - 1]!;
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    gain = (gain * (period - 1) + g) / period;
    loss = (loss * (period - 1) + l) / period;
  }
  if (loss === 0) return 100;
  const rs = gain / loss;
  return 100 - 100 / (1 + rs);
}

export function macd(values: number[]): { macd: number; signal: number; hist: number } | null {
  if (values.length < 35) return null;
  const fast = emaSeries(values, 12);
  const slow = emaSeries(values, 26);
  const line: number[] = [];
  for (let i = 0; i < values.length; i++) line.push(fast[i]! - slow[i]!);
  const sig = emaSeries(line, 9);
  const m = line[line.length - 1]!;
  const s = sig[sig.length - 1]!;
  return { macd: m, signal: s, hist: m - s };
}

export function bollinger(
  values: number[],
  period = 20,
  k = 2,
): { mid: number; upper: number; lower: number } | null {
  if (values.length < period) return null;
  const window = values.slice(-period);
  const mid = mean(window);
  const sd = stdev(window);
  return { mid, upper: mid + k * sd, lower: mid - k * sd };
}

export function stochastic(candles: Candle[], period = 14): number | null {
  if (candles.length < period) return null;
  const window = candles.slice(-period);
  let hi = -Infinity;
  let lo = Infinity;
  for (const c of window) {
    if (c.h > hi) hi = c.h;
    if (c.l < lo) lo = c.l;
  }
  if (hi === lo) return 50;
  return ((window[window.length - 1]!.c - lo) / (hi - lo)) * 100;
}

export function adx(candles: Candle[], period = 14): { adx: number; plus: number; minus: number } | null {
  if (candles.length < period * 2 + 1) return null;
  const trs: number[] = [];
  const plusDm: number[] = [];
  const minusDm: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i]!;
    const p = candles[i - 1]!;
    const up = c.h - p.h;
    const down = p.l - c.l;
    plusDm.push(up > down && up > 0 ? up : 0);
    minusDm.push(down > up && down > 0 ? down : 0);
    trs.push(Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c)));
  }
  const wilder = (arr: number[]) => {
    let s = 0;
    for (let i = 0; i < period; i++) s += arr[i]!;
    const out = [s];
    for (let i = period; i < arr.length; i++) {
      s = s - s / period + arr[i]!;
      out.push(s);
    }
    return out;
  };
  const str = wilder(trs);
  const sp = wilder(plusDm);
  const sm = wilder(minusDm);
  const dx: number[] = [];
  for (let i = 0; i < str.length; i++) {
    const tr = str[i]!;
    const pdi = tr > 0 ? (100 * sp[i]!) / tr : 0;
    const mdi = tr > 0 ? (100 * sm[i]!) / tr : 0;
    const den = pdi + mdi;
    dx.push(den === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / den);
  }
  if (dx.length < period) return null;
  let a = 0;
  for (let i = 0; i < period; i++) a += dx[i]!;
  a /= period;
  for (let i = period; i < dx.length; i++) a = (a * (period - 1) + dx[i]!) / period;
  const tr = str[str.length - 1]!;
  return {
    adx: a,
    plus: tr > 0 ? (100 * sp[sp.length - 1]!) / tr : 0,
    minus: tr > 0 ? (100 * sm[sm.length - 1]!) / tr : 0,
  };
}

export function lastEmaSeries(values: number[], period: number, n = 40): number[] {
  return emaSeries(values, period).slice(-n);
}

export function atr(candles: Candle[], period = 14): number | null {
  if (candles.length < period + 1) return null;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i]!;
    const prev = candles[i - 1]!;
    trs.push(Math.max(c.h - c.l, Math.abs(c.h - prev.c), Math.abs(c.l - prev.c)));
  }
  let a = mean(trs.slice(0, period));
  for (let i = period; i < trs.length; i++) {
    a = (a * (period - 1) + trs[i]!) / period;
  }
  return a;
}
