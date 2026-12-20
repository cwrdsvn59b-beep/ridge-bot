import type { Candle } from "./types";
import { mulberry32, randn } from "./math";

export function stepPrice(vol: number, mean: number, price: number, rng: () => number): number {
  const shock = rng() < 0.012 ? randn(rng) * vol * 6 : 0;
  const drift = 0.008 * (mean - price);
  const next = price + drift + randn(rng) * vol + shock;
  return Math.max(next, mean * 0.05);
}

export function seedHistory(mean: number, vol: number, tfSec: number, count: number, seed: number): Candle[] {
  const rng = mulberry32(seed);
  let price = mean * (0.985 + rng() * 0.03);
  const now = Date.now();
  const tfMs = tfSec * 1000;
  const candles: Candle[] = [];
  for (let i = count; i >= 1; i--) {
    const t = now - i * tfMs;
    const o = price;
    let h = o;
    let l = o;
    let c = o;
    for (let k = 0; k < 12; k++) {
      c = stepPrice(vol, mean, c, rng);
      if (c > h) h = c;
      if (c < l) l = c;
    }
    candles.push({ t, o, h, l, c });
    price = c;
  }
  return candles;
}

export function uniqueCandles(candles: Candle[]): Candle[] {
  const map = new Map<number, Candle>();
  for (const c of candles) {
    if (!Number.isFinite(c.t) || !Number.isFinite(c.c)) continue;
    map.set(c.t, c);
  }
  return [...map.values()].sort((a, b) => a.t - b.t);
}

export function openCandle(t: number, price: number): Candle {
  return { t, o: price, h: price, l: price, c: price };
}

export function applyTick(candle: Candle, price: number): Candle {
  return {
    ...candle,
    c: price,
    h: Math.max(candle.h, price),
    l: Math.min(candle.l, price),
  };
}
