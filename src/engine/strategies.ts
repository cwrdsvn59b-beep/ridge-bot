import { adx, atr, bollinger, closes, lastEma, macd, rsi, stochastic } from "./indicators";
import type { Candle, Position, Signal, StrategyId, Venue } from "./types";

export const RSI_FUTURES_PERIOD = 14;
export const RSI_FUTURES_OS = 30;
export const RSI_FUTURES_OB = 70;
export const RSI_FUTURES_EXIT = 50;

export type StrategyCtx = {
  venue: Venue;
  position: Position | null;
  losses?: number;
};

export const STRATEGY_META: Record<
  StrategyId,
  { label: string; blurb: string; pyClass: string }
> = {
  trend_rsi: {
    label: "Trend RSI",
    blurb:
      "Aggressive 1m fade. Short a green close through the last 6 highs or RSI 66+. Long a red close through the last 6 lows or RSI 34-. Quick target, tight stop.",
    pyClass: "TrendRsi",
  },
  rsi_futures: {
    label: "RSI futures",
    blurb: "RSI 14 on USDT-M. Long ≤ 30, short ≥ 70, flatten at 50. One position, no same-bar reverse.",
    pyClass: "RsiFutures",
  },
  rsi_reversal: {
    label: "RSI reversal",
    blurb: "Buy oversold, sell overbought. Mean-reversion on the last 8 bars.",
    pyClass: "RsiReversal",
  },
  ema_cross: {
    label: "EMA cross",
    blurb: "Fast EMA crossing slow EMA. Trend bursts on 7 / 21.",
    pyClass: "EmaCross",
  },
  macd_flip: {
    label: "MACD flip",
    blurb: "Histogram sign change against the signal line.",
    pyClass: "MacdFlip",
  },
  bollinger_bounce: {
    label: "Bollinger bounce",
    blurb: "Fade touches of the outer bands back toward the mid.",
    pyClass: "BollingerBounce",
  },
  stoch_reversal: {
    label: "Stochastic",
    blurb: "Turn at the extremes of the last 14 candles.",
    pyClass: "StochReversal",
  },
  three_candle: {
    label: "Three candle",
    blurb: "Reversal after a two-bar run, confirmed by a close back inside.",
    pyClass: "ThreeCandle",
  },
  majority: {
    label: "Majority vote",
    blurb: "RSI, MACD and Bollinger must agree. Fewer, cleaner tickets.",
    pyClass: "MajorityVote",
  },
};

const ALL_IDS = Object.keys(STRATEGY_META) as StrategyId[];

export function strategiesFor(venue: Venue): StrategyId[] {
  const rest = ALL_IDS.filter((id) => id !== "trend_rsi" && id !== "rsi_futures");
  if (venue === "linear") return ["trend_rsi", "rsi_futures", ...rest];
  return ["trend_rsi", ...rest];
}

function pack(side: Signal["side"], strength: number, reason: string, exit = false): Signal {
  return { side, strength: Math.min(1, Math.max(0, strength)), reason, exit };
}

export function trendRsiSignal(cs: Candle[], ctx?: StrategyCtx): Signal | null {
  if (cs.length < 12 || ctx?.position) return null;
  const last = cs[cs.length - 1]!;
  const price = last.c;
  if (price <= 0) return null;
  const a = atr(cs, 14);
  if (a != null && last.h - last.l > a * 3.5) return null;
  const box = cs.slice(-7, -1);
  if (box.length < 5) return null;
  let priorHi = -Infinity;
  let priorLo = Infinity;
  for (const c of box) {
    if (c.h > priorHi) priorHi = c.h;
    if (c.l < priorLo) priorLo = c.l;
  }
  const r = rsi(closes(cs), 7);
  const note = r == null ? "" : ` · RSI ${r.toFixed(1)}`;
  const stretchedUp = r != null && r >= 66;
  const stretchedDn = r != null && r <= 34;
  const green = last.c > last.o && (last.h - price) / price <= 0.005;
  const red = last.c < last.o && (price - last.l) / price <= 0.005;
  if (green && (last.c > priorHi || stretchedUp) && ctx?.venue !== "spot") {
    return pack("sell", 0.8, `Scalp short · green push${note}`);
  }
  if (red && (last.c < priorLo || stretchedDn)) {
    return pack("buy", 0.8, `Scalp long · red push${note}`);
  }
  return null;
}

export function trendWait(cs: Candle[]): string {
  const price = cs[cs.length - 1]?.c ?? 0;
  if (cs.length < 12 || price <= 0) return "Need more candles";
  const a = atr(cs, 14);
  const last = cs[cs.length - 1]!;
  if (a != null && last.h - last.l > a * 3.5) return "Spike too large";
  return "Aggressive scalp · green push shorts, red push longs";
}

export function rsiFuturesSignal(cs: Candle[], ctx?: StrategyCtx): Signal | null {
  const r = rsi(closes(cs), RSI_FUTURES_PERIOD);
  if (r == null) return null;
  const pos = ctx?.position ?? null;

  if (pos?.side === "buy") {
    if (r >= RSI_FUTURES_EXIT) {
      return pack("sell", 0.85, `RSI ${r.toFixed(1)} ≥ ${RSI_FUTURES_EXIT} — close long`, true);
    }
    return null;
  }
  if (pos?.side === "sell") {
    if (r <= RSI_FUTURES_EXIT) {
      return pack("buy", 0.85, `RSI ${r.toFixed(1)} ≤ ${RSI_FUTURES_EXIT} — close short`, true);
    }
    return null;
  }
  if (r <= RSI_FUTURES_OS) {
    return pack("buy", 0.55 + Math.min((RSI_FUTURES_OS - r) / 30, 0.4), `RSI ${r.toFixed(1)} oversold — long`);
  }
  if (r >= RSI_FUTURES_OB) {
    return pack("sell", 0.55 + Math.min((r - RSI_FUTURES_OB) / 30, 0.4), `RSI ${r.toFixed(1)} overbought — short`);
  }
  return null;
}

function rsiSignal(cs: Candle[]): Signal | null {
  const r = rsi(closes(cs), 8);
  if (r == null) return null;
  if (r <= 32) return pack("buy", (32 - r) / 32 + 0.45, `RSI ${r.toFixed(1)} oversold`);
  if (r >= 68) return pack("sell", (r - 68) / 32 + 0.45, `RSI ${r.toFixed(1)} overbought`);
  return null;
}

function emaSignal(cs: Candle[]): Signal | null {
  const px = closes(cs);
  const fast = lastEma(px, 7);
  const slow = lastEma(px, 21);
  const prevFast = lastEma(px.slice(0, -1), 7);
  const prevSlow = lastEma(px.slice(0, -1), 21);
  if (fast == null || slow == null || prevFast == null || prevSlow == null) return null;
  const gap = Math.abs(fast - slow) / (slow || 1);
  if (prevFast <= prevSlow && fast > slow) {
    return pack("buy", 0.55 + Math.min(gap * 80, 0.35), "EMA 7 crossed above 21");
  }
  if (prevFast >= prevSlow && fast < slow) {
    return pack("sell", 0.55 + Math.min(gap * 80, 0.35), "EMA 7 crossed below 21");
  }
  return null;
}

function macdSignal(cs: Candle[]): Signal | null {
  const now = macd(closes(cs));
  const prev = macd(closes(cs.slice(0, -1)));
  if (!now || !prev) return null;
  if (prev.hist <= 0 && now.hist > 0) {
    return pack("buy", 0.58 + Math.min(Math.abs(now.hist) * 40, 0.3), "MACD histogram flipped up");
  }
  if (prev.hist >= 0 && now.hist < 0) {
    return pack("sell", 0.58 + Math.min(Math.abs(now.hist) * 40, 0.3), "MACD histogram flipped down");
  }
  return null;
}

function bollSignal(cs: Candle[]): Signal | null {
  const px = closes(cs);
  const b = bollinger(px, 20, 2);
  if (!b) return null;
  const last = px[px.length - 1]!;
  const width = b.upper - b.lower || 1;
  if (last <= b.lower) {
    return pack("buy", 0.6 + Math.min((b.lower - last) / width, 0.3), "Close at lower band");
  }
  if (last >= b.upper) {
    return pack("sell", 0.6 + Math.min((last - b.upper) / width, 0.3), "Close at upper band");
  }
  return null;
}

function stochSignal(cs: Candle[]): Signal | null {
  const k = stochastic(cs, 14);
  if (k == null) return null;
  if (k <= 20) return pack("buy", 0.5 + (20 - k) / 40, `Stoch ${k.toFixed(0)} oversold`);
  if (k >= 80) return pack("sell", 0.5 + (k - 80) / 40, `Stoch ${k.toFixed(0)} overbought`);
  return null;
}

function threeSignal(cs: Candle[]): Signal | null {
  if (cs.length < 4) return null;
  const a = cs[cs.length - 4]!;
  const b = cs[cs.length - 3]!;
  const c = cs[cs.length - 2]!;
  const d = cs[cs.length - 1]!;
  const down3 = a.c > a.o && b.c < b.o && c.c < c.o && d.c > d.o && d.c > c.c;
  const up3 = a.c < a.o && b.c > b.o && c.c > c.o && d.c < d.o && d.c < c.c;
  if (down3) return pack("buy", 0.62, "Bullish close after 2 red");
  if (up3) return pack("sell", 0.62, "Bearish close after 2 green");
  return null;
}

function majoritySignal(cs: Candle[]): Signal | null {
  const votes = [rsiSignal(cs), macdSignal(cs), bollSignal(cs), stochSignal(cs)].filter(
    (s): s is Signal => s != null,
  );
  if (votes.length < 2) return null;
  const buys = votes.filter((v) => v.side === "buy");
  const sells = votes.filter((v) => v.side === "sell");
  if (buys.length >= 2 && buys.length > sells.length) {
    const strength = Math.min(1, buys.reduce((s, v) => s + v.strength, 0) / buys.length + 0.08);
    return pack("buy", strength, buys.map((v) => v.reason).join(" · "));
  }
  if (sells.length >= 2 && sells.length > buys.length) {
    const strength = Math.min(1, sells.reduce((s, v) => s + v.strength, 0) / sells.length + 0.08);
    return pack("sell", strength, sells.map((v) => v.reason).join(" · "));
  }
  return null;
}

const IMPL: Record<Exclude<StrategyId, "rsi_futures" | "trend_rsi">, (cs: Candle[]) => Signal | null> = {
  rsi_reversal: rsiSignal,
  ema_cross: emaSignal,
  macd_flip: macdSignal,
  bollinger_bounce: bollSignal,
  stoch_reversal: stochSignal,
  three_candle: threeSignal,
  majority: majoritySignal,
};

export function evaluate(strategy: StrategyId, candles: Candle[], ctx?: StrategyCtx): Signal | null {
  if (strategy === "trend_rsi") {
    if (candles.length < 55) return null;
    return trendRsiSignal(candles, ctx);
  }
  if (candles.length < 30) return null;
  if (strategy === "rsi_futures") return rsiFuturesSignal(candles, ctx);
  return IMPL[strategy](candles);
}
