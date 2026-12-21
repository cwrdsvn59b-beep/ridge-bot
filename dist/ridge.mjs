// src/server/main.ts
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";

// src/engine/clock.ts
var source = () => Date.now();
var nowMs = () => source();

// src/engine/markets.ts
var MARKETS = [
  { symbol: "BTCUSDT", base: "BTC", quote: "USDT", digits: 2, qtyDigits: 5, vol: 18 },
  { symbol: "ETHUSDT", base: "ETH", quote: "USDT", digits: 2, qtyDigits: 4, vol: 1.4 },
  { symbol: "SOLUSDT", base: "SOL", quote: "USDT", digits: 3, qtyDigits: 2, vol: 0.22 },
  { symbol: "XRPUSDT", base: "XRP", quote: "USDT", digits: 4, qtyDigits: 1, vol: 2e-3 },
  { symbol: "DOGEUSDT", base: "DOGE", quote: "USDT", digits: 5, qtyDigits: 0, vol: 4e-4 },
  { symbol: "BNBUSDT", base: "BNB", quote: "USDT", digits: 2, qtyDigits: 2, vol: 0.6 },
  { symbol: "ADAUSDT", base: "ADA", quote: "USDT", digits: 4, qtyDigits: 0, vol: 2e-3 },
  { symbol: "LINKUSDT", base: "LINK", quote: "USDT", digits: 3, qtyDigits: 1, vol: 0.03 },
  { symbol: "AVAXUSDT", base: "AVAX", quote: "USDT", digits: 3, qtyDigits: 1, vol: 0.05 },
  { symbol: "SUIUSDT", base: "SUI", quote: "USDT", digits: 4, qtyDigits: 0, vol: 6e-3 },
  { symbol: "LTCUSDT", base: "LTC", quote: "USDT", digits: 2, qtyDigits: 1, vol: 0.12 },
  // meme coins; Bybit quotes the smallest ones per 1000 coins
  { symbol: "1000PEPEUSDT", base: "1000PEPE", quote: "USDT", digits: 7, qtyDigits: 0, vol: 2e-5 },
  { symbol: "SHIB1000USDT", base: "SHIB1000", quote: "USDT", digits: 6, qtyDigits: 0, vol: 3e-5 },
  { symbol: "1000BONKUSDT", base: "1000BONK", quote: "USDT", digits: 6, qtyDigits: 0, vol: 2e-5 },
  { symbol: "WIFUSDT", base: "WIF", quote: "USDT", digits: 4, qtyDigits: 0, vol: 6e-3 },
  { symbol: "1000FLOKIUSDT", base: "1000FLOKI", quote: "USDT", digits: 5, qtyDigits: 0, vol: 6e-4 }
];
var MEME = /* @__PURE__ */ new Set(["DOGEUSDT", "1000PEPEUSDT", "SHIB1000USDT", "1000BONKUSDT", "WIFUSDT", "1000FLOKIUSDT"]);
function fmtPx(symbol, v) {
  return v.toFixed(getMarket(symbol).digits);
}
var MARKET_MAP = new Map(MARKETS.map((m) => [m.symbol, m]));
function getMarket(symbol) {
  return MARKET_MAP.get(symbol) ?? MARKETS[0];
}
var INTERVALS = [
  { id: "10s", label: "10s", sec: 10 },
  { id: "1", label: "1m", sec: 60 },
  { id: "5", label: "5m", sec: 300 },
  { id: "15", label: "15m", sec: 900 }
];
function intervalSec(id) {
  return INTERVALS.find((i) => i.id === id)?.sec ?? 60;
}
function intervalMs(id) {
  return intervalSec(id) * 1e3;
}
var SPOT_FEE = 1e-3;
var LINEAR_FEE = 55e-5;
var START_CASH = 1e4;
var WORKING = {
  strategy: "trend_rsi",
  minStrength: 0.62,
  cooldownSec: 40,
  maxTrades: 48,
  dailyLossLimit: 150,
  maxConsecutiveLosses: 4,
  stopLossPct: 18e-4,
  riskPct: 4e-3,
  takeProfitR: 1.2
};
var DEFAULT_SPOT = {
  ...WORKING,
  notional: 1500,
  leverage: 1
};
var DEFAULT_LINEAR = {
  ...WORKING,
  notional: 2e3,
  leverage: 5,
  stopMinPct: 8e-3,
  stopMaxPct: 0.012,
  minTargetPct: 0.015,
  maxHoldMin: 120,
  trendEma: 200
};
var LEVERAGE = [1, 2, 5, 10, 20];
var STOP_LOSS = [0, 5e-3, 0.01, 0.015, 0.02, 0.03, 0.05];

// src/engine/math.ts
function mean(xs) {
  if (xs.length === 0) return 0;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}
function stdev(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  let v = 0;
  for (const x of xs) v += (x - m) ** 2;
  return Math.sqrt(v / (xs.length - 1));
}
function uid(prefix) {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

// src/engine/market.ts
function uniqueCandles(candles) {
  const map = /* @__PURE__ */ new Map();
  for (const c of candles) {
    if (!Number.isFinite(c.t) || !Number.isFinite(c.c)) continue;
    map.set(c.t, c);
  }
  return [...map.values()].sort((a, b) => a.t - b.t);
}
function openCandle(t, price) {
  return { t, o: price, h: price, l: price, c: price };
}
function applyTick(candle, price) {
  return {
    ...candle,
    c: price,
    h: Math.max(candle.h, price),
    l: Math.min(candle.l, price)
  };
}

// src/engine/indicators.ts
function closes(candles) {
  return candles.map((c) => c.c);
}
function emaSeries(values, period) {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out = [];
  let prev = values[0];
  for (const v of values) {
    prev = v * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}
function lastEma(values, period) {
  if (values.length < period) return null;
  const s = emaSeries(values, period);
  return s[s.length - 1] ?? null;
}
function rsi(values, period = 14) {
  if (values.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    gain = (gain * (period - 1) + g) / period;
    loss = (loss * (period - 1) + l) / period;
  }
  if (loss === 0) return 100;
  const rs = gain / loss;
  return 100 - 100 / (1 + rs);
}
function macd(values) {
  if (values.length < 35) return null;
  const fast = emaSeries(values, 12);
  const slow = emaSeries(values, 26);
  const line = [];
  for (let i = 0; i < values.length; i++) line.push(fast[i] - slow[i]);
  const sig = emaSeries(line, 9);
  const m = line[line.length - 1];
  const s = sig[sig.length - 1];
  return { macd: m, signal: s, hist: m - s };
}
function bollinger(values, period = 20, k = 2) {
  if (values.length < period) return null;
  const window2 = values.slice(-period);
  const mid = mean(window2);
  const sd = stdev(window2);
  return { mid, upper: mid + k * sd, lower: mid - k * sd };
}
function stochastic(candles, period = 14) {
  if (candles.length < period) return null;
  const window2 = candles.slice(-period);
  let hi = -Infinity;
  let lo = Infinity;
  for (const c of window2) {
    if (c.h > hi) hi = c.h;
    if (c.l < lo) lo = c.l;
  }
  if (hi === lo) return 50;
  return (window2[window2.length - 1].c - lo) / (hi - lo) * 100;
}
function atr(candles, period = 14) {
  if (candles.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prev = candles[i - 1];
    trs.push(Math.max(c.h - c.l, Math.abs(c.h - prev.c), Math.abs(c.l - prev.c)));
  }
  let a = mean(trs.slice(0, period));
  for (let i = period; i < trs.length; i++) {
    a = (a * (period - 1) + trs[i]) / period;
  }
  return a;
}

// src/engine/note.ts
var note = "Watching the next 1m close.";
function setBotNote(text) {
  note = text;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("ridge-note", { detail: text }));
  }
}

// src/engine/strategies.ts
var RSI_FUTURES_PERIOD = 14;
var RSI_FUTURES_OS = 30;
var RSI_FUTURES_OB = 70;
var RSI_FUTURES_EXIT = 50;
var STRATEGY_META = {
  trend_rsi: {
    label: "Trend RSI",
    blurb: "Aggressive 1m fade. Short a green close through the last 6 highs or RSI 66+. Long a red close through the last 6 lows or RSI 34-. Quick target, tight stop.",
    pyClass: "TrendRsi"
  },
  rsi_futures: {
    label: "RSI futures",
    blurb: "RSI 14 on USDT-M. Long \u2264 30, short \u2265 70, flatten at 50. One position, no same-bar reverse.",
    pyClass: "RsiFutures"
  },
  rsi_reversal: {
    label: "RSI reversal",
    blurb: "Buy oversold, sell overbought. Mean-reversion on the last 8 bars.",
    pyClass: "RsiReversal"
  },
  ema_cross: {
    label: "EMA cross",
    blurb: "Fast EMA crossing slow EMA. Trend bursts on 7 / 21.",
    pyClass: "EmaCross"
  },
  macd_flip: {
    label: "MACD flip",
    blurb: "Histogram sign change against the signal line.",
    pyClass: "MacdFlip"
  },
  bollinger_bounce: {
    label: "Bollinger bounce",
    blurb: "Fade touches of the outer bands back toward the mid.",
    pyClass: "BollingerBounce"
  },
  stoch_reversal: {
    label: "Stochastic",
    blurb: "Turn at the extremes of the last 14 candles.",
    pyClass: "StochReversal"
  },
  three_candle: {
    label: "Three candle",
    blurb: "Reversal after a two-bar run, confirmed by a close back inside.",
    pyClass: "ThreeCandle"
  },
  majority: {
    label: "Majority vote",
    blurb: "RSI, MACD and Bollinger must agree. Fewer, cleaner tickets.",
    pyClass: "MajorityVote"
  }
};
var ALL_IDS = Object.keys(STRATEGY_META);
function strategiesFor(venue) {
  const rest = ALL_IDS.filter((id) => id !== "trend_rsi" && id !== "rsi_futures");
  if (venue === "linear") return ["trend_rsi", "rsi_futures", ...rest];
  return ["trend_rsi", ...rest];
}
function pack(side, strength, reason, exit = false) {
  return { side, strength: Math.min(1, Math.max(0, strength)), reason, exit };
}
function trendRsiSignal(cs, ctx) {
  if (cs.length < 12 || ctx?.position) return null;
  const last = cs[cs.length - 1];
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
  const note2 = r == null ? "" : ` \xB7 RSI ${r.toFixed(1)}`;
  const stretchedUp = r != null && r >= 66;
  const stretchedDn = r != null && r <= 34;
  const green = last.c > last.o && (last.h - price) / price <= 5e-3;
  const red = last.c < last.o && (price - last.l) / price <= 5e-3;
  if (green && (last.c > priorHi || stretchedUp) && ctx?.venue !== "spot") {
    return pack("sell", 0.8, `Scalp short \xB7 green push${note2}`);
  }
  if (red && (last.c < priorLo || stretchedDn)) {
    return pack("buy", 0.8, `Scalp long \xB7 red push${note2}`);
  }
  return null;
}
function trendWait(cs) {
  const price = cs[cs.length - 1]?.c ?? 0;
  if (cs.length < 12 || price <= 0) return "Need more candles";
  const a = atr(cs, 14);
  const last = cs[cs.length - 1];
  if (a != null && last.h - last.l > a * 3.5) return "Spike too large";
  return "Aggressive scalp \xB7 green push shorts, red push longs";
}
function rsiFuturesSignal(cs, ctx) {
  const r = rsi(closes(cs), RSI_FUTURES_PERIOD);
  if (r == null) return null;
  const pos = ctx?.position ?? null;
  if (pos?.side === "buy") {
    if (r >= RSI_FUTURES_EXIT) {
      return pack("sell", 0.85, `RSI ${r.toFixed(1)} \u2265 ${RSI_FUTURES_EXIT} \u2014 close long`, true);
    }
    return null;
  }
  if (pos?.side === "sell") {
    if (r <= RSI_FUTURES_EXIT) {
      return pack("buy", 0.85, `RSI ${r.toFixed(1)} \u2264 ${RSI_FUTURES_EXIT} \u2014 close short`, true);
    }
    return null;
  }
  if (r <= RSI_FUTURES_OS) {
    return pack("buy", 0.55 + Math.min((RSI_FUTURES_OS - r) / 30, 0.4), `RSI ${r.toFixed(1)} oversold \u2014 long`);
  }
  if (r >= RSI_FUTURES_OB) {
    return pack("sell", 0.55 + Math.min((r - RSI_FUTURES_OB) / 30, 0.4), `RSI ${r.toFixed(1)} overbought \u2014 short`);
  }
  return null;
}
function rsiSignal(cs) {
  const r = rsi(closes(cs), 8);
  if (r == null) return null;
  if (r <= 32) return pack("buy", (32 - r) / 32 + 0.45, `RSI ${r.toFixed(1)} oversold`);
  if (r >= 68) return pack("sell", (r - 68) / 32 + 0.45, `RSI ${r.toFixed(1)} overbought`);
  return null;
}
function emaSignal(cs) {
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
function macdSignal(cs) {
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
function bollSignal(cs) {
  const px = closes(cs);
  const b = bollinger(px, 20, 2);
  if (!b) return null;
  const last = px[px.length - 1];
  const width = b.upper - b.lower || 1;
  if (last <= b.lower) {
    return pack("buy", 0.6 + Math.min((b.lower - last) / width, 0.3), "Close at lower band");
  }
  if (last >= b.upper) {
    return pack("sell", 0.6 + Math.min((last - b.upper) / width, 0.3), "Close at upper band");
  }
  return null;
}
function stochSignal(cs) {
  const k = stochastic(cs, 14);
  if (k == null) return null;
  if (k <= 20) return pack("buy", 0.5 + (20 - k) / 40, `Stoch ${k.toFixed(0)} oversold`);
  if (k >= 80) return pack("sell", 0.5 + (k - 80) / 40, `Stoch ${k.toFixed(0)} overbought`);
  return null;
}
function threeSignal(cs) {
  if (cs.length < 4) return null;
  const a = cs[cs.length - 4];
  const b = cs[cs.length - 3];
  const c = cs[cs.length - 2];
  const d = cs[cs.length - 1];
  const down3 = a.c > a.o && b.c < b.o && c.c < c.o && d.c > d.o && d.c > c.c;
  const up3 = a.c < a.o && b.c > b.o && c.c > c.o && d.c < d.o && d.c < c.c;
  if (down3) return pack("buy", 0.62, "Bullish close after 2 red");
  if (up3) return pack("sell", 0.62, "Bearish close after 2 green");
  return null;
}
function majoritySignal(cs) {
  const votes = [rsiSignal(cs), macdSignal(cs), bollSignal(cs), stochSignal(cs)].filter(
    (s) => s != null
  );
  if (votes.length < 2) return null;
  const buys = votes.filter((v) => v.side === "buy");
  const sells = votes.filter((v) => v.side === "sell");
  if (buys.length >= 2 && buys.length > sells.length) {
    const strength = Math.min(1, buys.reduce((s, v) => s + v.strength, 0) / buys.length + 0.08);
    return pack("buy", strength, buys.map((v) => v.reason).join(" \xB7 "));
  }
  if (sells.length >= 2 && sells.length > buys.length) {
    const strength = Math.min(1, sells.reduce((s, v) => s + v.strength, 0) / sells.length + 0.08);
    return pack("sell", strength, sells.map((v) => v.reason).join(" \xB7 "));
  }
  return null;
}
var IMPL = {
  rsi_reversal: rsiSignal,
  ema_cross: emaSignal,
  macd_flip: macdSignal,
  bollinger_bounce: bollSignal,
  stoch_reversal: stochSignal,
  three_candle: threeSignal,
  majority: majoritySignal
};
function evaluate(strategy, candles, ctx) {
  if (strategy === "trend_rsi") {
    if (candles.length < 55) return null;
    return trendRsiSignal(candles, ctx);
  }
  if (candles.length < 30) return null;
  if (strategy === "rsi_futures") return rsiFuturesSignal(candles, ctx);
  return IMPL[strategy](candles);
}

// src/engine/filters.ts
var TUNE_DEFAULTS = {
  minStrength: 0.62,
  cooldownSec: 40,
  takeProfitR: 1.2,
  stopLossPct: 18e-4,
  riskPct: 4e-3,
  maxConsecutiveLosses: 4,
  dailyLossLimit: 150
};
function autoTune(desk2) {
  const c = { ...desk2.config };
  for (const [k, v] of Object.entries(TUNE_DEFAULTS)) {
    const cur = c[k];
    if (typeof cur !== "number" || !Number.isFinite(cur) || cur < 0) c[k] = v;
  }
  return c;
}
function entryGate(desk2) {
  if (desk2.consecutiveLosses >= desk2.config.maxConsecutiveLosses) {
    return "Auto-lock \u2014 loss streak. No new entries.";
  }
  if (desk2.sessionPnl <= -desk2.config.dailyLossLimit) {
    return "Auto-lock \u2014 daily loss limit.";
  }
  return null;
}

// src/engine/engine.ts
var MAX_CANDLES = 320;
var MAX_HISTORY = 120;
var MAX_LOGS = 80;
var MAX_EQUITY = 160;
function emptyDesk(venue) {
  return {
    venue,
    symbol: "BTCUSDT",
    interval: "1",
    candles: [],
    forming: null,
    lastPrice: 0,
    cash: START_CASH,
    startCash: START_CASH,
    baseQty: 0,
    avgCost: 0,
    position: null,
    sessionPnl: 0,
    config: venue === "spot" ? { ...DEFAULT_SPOT } : { ...DEFAULT_LINEAR },
    botOn: true,
    lastBarT: 0,
    lastSignalAt: 0,
    consecutiveLosses: 0,
    tradesToday: 0,
    history: [],
    logs: [],
    equity: [{ t: nowMs(), v: START_CASH }],
    feed: "sim"
  };
}
function pushLog(desk2, kind, text) {
  desk2.logs = [{ id: uid("log"), t: nowMs(), kind, text }, ...desk2.logs].slice(0, MAX_LOGS);
}
function equity(desk2) {
  if (desk2.venue === "spot") return desk2.cash + desk2.baseQty * desk2.lastPrice;
  const pos = desk2.position;
  if (!pos) return desk2.cash;
  return desk2.cash + pos.margin + upnl(desk2);
}
function upnl(desk2) {
  const pos = desk2.position;
  if (!pos || desk2.lastPrice <= 0) return 0;
  return pos.side === "buy" ? (desk2.lastPrice - pos.entry) * pos.qty : (pos.entry - desk2.lastPrice) * pos.qty;
}
function liqPrice(desk2) {
  const pos = desk2.position;
  if (!pos || desk2.venue !== "linear") return null;
  const buf = 0.9 / Math.max(1, desk2.config.leverage);
  return pos.side === "buy" ? pos.entry * (1 - buf) : pos.entry * (1 + buf);
}
function stopPrice(desk2) {
  const pos = desk2.position;
  if (desk2.venue === "linear") {
    if (!pos) return null;
    if (pos.stop && pos.stop > 0) return pos.stop;
  }
  const pct = Math.max(0, desk2.config.stopLossPct ?? 0);
  if (pct <= 0) {
    if (pos?.stop && pos.stop > 0) return pos.stop;
    return null;
  }
  if (desk2.venue === "spot") {
    if (desk2.baseQty <= 0 || desk2.avgCost <= 0) return null;
    const pct2 = Math.max(desk2.config.stopLossPct ?? 0.015, 7e-3);
    const base = desk2.avgCost * (1 - pct2);
    const trailed = desk2.trailStop && desk2.trailStop > 0 ? desk2.trailStop : 0;
    return Math.max(base, trailed);
  }
  if (!pos) return null;
  return pos.side === "buy" ? pos.entry * (1 - pct) : pos.entry * (1 + pct);
}
function takePrice(desk2) {
  const pos = desk2.position;
  if (!pos) return null;
  if (pos.take && pos.take > 0) return pos.take;
  const r = desk2.config.takeProfitR ?? 0;
  if (r <= 0) return null;
  const sl = stopPrice(desk2);
  if (sl == null) return null;
  const dist = Math.abs(pos.entry - sl);
  if (dist <= 0) return null;
  return pos.side === "buy" ? pos.entry + dist * r : pos.entry - dist * r;
}
var FIXED_STOP_MIN = 5e-3;
function brackets(desk2, side, price) {
  const last = desk2.candles[desk2.candles.length - 1];
  const fixed = desk2.config.stopLossPct ?? 0;
  let dist;
  if (fixed >= FIXED_STOP_MIN) {
    dist = price * fixed;
  } else {
    const floor = price * (desk2.config.stopMinPct ?? 15e-4);
    const cap = price * Math.max(desk2.config.stopMaxPct ?? 22e-4, desk2.config.stopMinPct ?? 15e-4);
    dist = (floor + cap) / 2;
    if (last && side === "sell") dist = Math.max(dist, last.h - price + price * 2e-4);
    if (last && side === "buy") dist = Math.max(dist, price - last.l + price * 2e-4);
    dist = Math.min(cap, Math.max(floor, dist));
  }
  const r = desk2.config.takeProfitR > 0 ? desk2.config.takeProfitR : 1.2;
  const reward = Math.max(dist * r, price * (desk2.config.minTargetPct ?? 28e-4));
  if (side === "buy") return { stop: price - dist, take: price + reward, dist };
  return { stop: price + dist, take: price - reward, dist };
}
function rescaleOpenBracket(desk2) {
  const pos = desk2.position;
  if (!pos || desk2.venue !== "linear" || pos.entry <= 0 || pos.stop != null && pos.stop > 0) return desk2;
  const next = brackets(desk2, pos.side, pos.entry);
  const px = desk2.lastPrice;
  if (pos.side === "buy" && (next.stop >= px || next.take <= pos.entry)) return desk2;
  if (pos.side === "sell" && (next.stop <= px || next.take >= pos.entry)) return desk2;
  const tighter = pos.stop != null && (pos.side === "buy" ? pos.stop >= next.stop : pos.stop <= next.stop);
  if (tighter && pos.take === next.take) return desk2;
  if (pos.stop === next.stop && pos.take === next.take) return desk2;
  return { ...desk2, position: { ...pos, stop: next.stop, take: next.take, risk: next.dist, seenHi: px, seenLo: px } };
}
function sizeNotional(desk2, price, dist) {
  const eq = Math.max(0, equity(desk2));
  const risk = eq * Math.max(2e-3, desk2.config.riskPct ?? 0.01);
  const fromRisk = dist > 0 ? risk / dist * price : desk2.config.notional;
  const lev = Math.max(1, desk2.config.leverage);
  const cap = Math.min(desk2.config.notional, desk2.cash * lev * 0.9);
  return Math.max(10, Math.min(fromRisk, cap));
}
function record(desk2, trade, pnl) {
  if (pnl != null) {
    desk2.sessionPnl += pnl;
    if (pnl < 0) desk2.consecutiveLosses += 1;
    else if (pnl > 0) desk2.consecutiveLosses = 0;
    if (desk2.consecutiveLosses >= desk2.config.maxConsecutiveLosses) {
      desk2.botOn = false;
      pushLog(desk2, "risk", "Bot paused \u2014 loss streak cap");
    }
    if (desk2.sessionPnl <= -desk2.config.dailyLossLimit) {
      desk2.botOn = false;
      pushLog(desk2, "risk", "Bot paused \u2014 daily loss limit");
    }
  }
  if (pnl == null) desk2.tradesToday += 1;
  desk2.history = [trade, ...desk2.history].slice(0, MAX_HISTORY);
  desk2.equity = [...desk2.equity, { t: trade.t, v: equity(desk2) }].slice(-MAX_EQUITY);
}
function utcDay(t = nowMs()) {
  return new Date(t).toISOString().slice(0, 10);
}
function rollDay(desk2) {
  const today = utcDay();
  if (desk2.day === today) return;
  if (desk2.day) {
    desk2.tradesToday = 0;
    desk2.sessionPnl = 0;
    desk2.consecutiveLosses = 0;
    pushLog(desk2, "info", `New day ${today} \u2014 daily counters reset`);
  }
  desk2.day = today;
}
function riskHalt(desk2) {
  if (desk2.tradesToday >= desk2.config.maxTrades) return "Max trades for this session";
  if (desk2.consecutiveLosses >= desk2.config.maxConsecutiveLosses) return "Loss streak cap";
  if (desk2.sessionPnl <= -desk2.config.dailyLossLimit) return "Daily loss limit";
  return null;
}
function executeSpot(desk2, side, source2, reason) {
  const halt = riskHalt(desk2);
  if (halt) {
    pushLog(desk2, "risk", halt);
    if (source2 === "bot") desk2.botOn = false;
    return desk2;
  }
  const price = desk2.lastPrice;
  if (price <= 0) return desk2;
  if (side === "buy") {
    const notional = Math.min(desk2.config.notional, desk2.cash);
    if (notional < 5) {
      pushLog(desk2, "risk", "Not enough USDT to buy");
      return desk2;
    }
    const fee2 = notional * SPOT_FEE;
    const qty2 = (notional - fee2) / price;
    const newQty = desk2.baseQty + qty2;
    desk2.avgCost = newQty > 0 ? (desk2.avgCost * desk2.baseQty + price * qty2) / newQty : 0;
    desk2.cash -= notional;
    desk2.baseQty = newQty;
    const pct = Math.max(desk2.config.stopLossPct ?? 0.015, 7e-3);
    desk2.trailStop = price * (1 - pct);
    desk2.spotSeenHi = price;
    desk2.spotSeenLo = price;
    const trade2 = {
      id: uid("tr"),
      venue: "spot",
      symbol: desk2.symbol,
      side: "buy",
      action: "buy",
      qty: qty2,
      price,
      fee: fee2,
      notional,
      source: source2,
      reason,
      t: nowMs()
    };
    record(desk2, trade2);
    pushLog(desk2, "trade", `${source2 === "bot" ? "Bot" : "Manual"} BUY ${qty2.toFixed(6)} ${desk2.symbol} @ ${price}`);
    return desk2;
  }
  const want = desk2.config.notional / price;
  const qty = Math.min(want, desk2.baseQty);
  if (qty <= 0) {
    pushLog(desk2, "risk", "No inventory to sell");
    return desk2;
  }
  const gross = qty * price;
  const fee = gross * SPOT_FEE;
  const pnl = (price - desk2.avgCost) * qty - fee;
  desk2.cash += gross - fee;
  desk2.baseQty -= qty;
  if (desk2.baseQty <= 1e-12) {
    desk2.baseQty = 0;
    desk2.avgCost = 0;
  }
  const trade = {
    id: uid("tr"),
    venue: "spot",
    symbol: desk2.symbol,
    side: "sell",
    action: "sell",
    qty,
    price,
    fee,
    notional: gross,
    pnl,
    source: source2,
    reason,
    t: nowMs()
  };
  record(desk2, trade, pnl);
  pushLog(
    desk2,
    "settle",
    `${source2 === "bot" ? "Bot" : "Manual"} SELL ${qty.toFixed(6)} ${desk2.symbol} \xB7 ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} USDT`
  );
  return desk2;
}
function closeLinear(desk2, source2, reason, action = "close", fill) {
  const pos = desk2.position;
  if (!pos) return;
  const price = fill ?? desk2.lastPrice;
  const raw = pos.side === "buy" ? (price - pos.entry) * pos.qty : (pos.entry - price) * pos.qty;
  const fee = pos.qty * price * LINEAR_FEE;
  const entryFee = pos.entryFee ?? 0;
  const pnl = raw - fee - entryFee;
  desk2.cash += pos.margin + raw - fee;
  const trade = {
    id: uid("tr"),
    venue: "linear",
    symbol: desk2.symbol,
    side: pos.side === "buy" ? "sell" : "buy",
    action,
    qty: pos.qty,
    price,
    fee: fee + entryFee,
    notional: pos.qty * price,
    pnl,
    source: source2,
    reason,
    t: nowMs()
  };
  desk2.position = null;
  record(desk2, trade, pnl);
  desk2.lastSignalAt = nowMs();
  const tag = action === "liq" ? "LIQ" : action === "stop" ? "Stop" : action === "tp" ? "TP" : "Close";
  pushLog(
    desk2,
    action === "liq" || action === "stop" ? "risk" : "settle",
    `${tag} ${pos.side.toUpperCase()} ${desk2.symbol} \xB7 ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} USDT`
  );
}
function executeLinear(desk2, side, source2, reason) {
  const halt = riskHalt(desk2);
  if (halt) {
    pushLog(desk2, "risk", halt);
    if (source2 === "bot") desk2.botOn = false;
    return desk2;
  }
  const price = desk2.lastPrice;
  if (price <= 0) return desk2;
  const pos = desk2.position;
  if (pos) {
    if (pos.side === side) {
      pushLog(desk2, "info", "Already in this position");
      return desk2;
    }
    closeLinear(desk2, source2, reason ?? "reverse");
    return desk2;
  }
  const { stop, take, dist } = brackets(desk2, side, price);
  const notional = sizeNotional(desk2, price, dist);
  const lev = Math.max(1, desk2.config.leverage);
  const margin = notional / lev;
  const fee = notional * LINEAR_FEE;
  if (desk2.cash < margin + fee) {
    pushLog(desk2, "risk", "Not enough margin");
    return desk2;
  }
  const qty = notional / price;
  desk2.cash -= margin + fee;
  desk2.position = {
    side,
    qty,
    entry: price,
    margin,
    stop,
    take,
    risk: dist,
    openedAt: nowMs(),
    entryFee: fee,
    seenHi: price,
    seenLo: price
  };
  const trade = {
    id: uid("tr"),
    venue: "linear",
    symbol: desk2.symbol,
    side,
    action: "open",
    qty,
    price,
    fee,
    notional,
    source: source2,
    reason,
    t: nowMs()
  };
  record(desk2, trade);
  pushLog(
    desk2,
    "trade",
    `${source2 === "bot" ? "Bot" : "Manual"} ${side === "buy" ? "LONG" : "SHORT"} ${qty.toFixed(6)} ${desk2.symbol} \xB7 ${lev}x @ ${fmtPx(desk2.symbol, price)} \xB7 SL ${fmtPx(desk2.symbol, stop)} TP ${fmtPx(desk2.symbol, take)}`
  );
  return desk2;
}
function execute(desk2, side, source2, reason) {
  const next = cloneDesk(desk2);
  rollDay(next);
  if (next.venue === "spot") return executeSpot(next, side, source2, reason);
  return executeLinear(next, side, source2, reason);
}
function closePosition(desk2) {
  const next = cloneDesk(desk2);
  if (next.venue === "spot") {
    flattenSpot(next, "manual", "flatten");
    return next;
  }
  if (!next.position) return next;
  closeLinear(next, "manual", "flatten");
  return next;
}
function flattenSpot(desk2, source2, reason, action = "sell", fill) {
  if (desk2.baseQty <= 0) return;
  const price = fill ?? desk2.lastPrice;
  const qty = desk2.baseQty;
  const gross = qty * price;
  const fee = gross * SPOT_FEE;
  const pnl = (price - desk2.avgCost) * qty - fee;
  desk2.cash += gross - fee;
  desk2.baseQty = 0;
  desk2.avgCost = 0;
  desk2.trailStop = void 0;
  desk2.spotSeenHi = void 0;
  desk2.spotSeenLo = void 0;
  const trade = {
    id: uid("tr"),
    venue: "spot",
    symbol: desk2.symbol,
    side: "sell",
    action,
    qty,
    price,
    fee,
    notional: gross,
    pnl,
    source: source2,
    reason,
    t: nowMs()
  };
  record(desk2, trade, pnl);
  desk2.lastSignalAt = nowMs() + Math.max(desk2.config.cooldownSec ?? 40, 12) * 1e3;
  const tag = action === "stop" ? "Stop" : action === "tp" ? "TP" : "Flatten";
  pushLog(desk2, action === "stop" ? "risk" : "settle", `${tag} ${desk2.symbol} \xB7 ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} USDT`);
}
function cloneDesk(desk2) {
  return {
    ...desk2,
    config: { ...desk2.config },
    position: desk2.position ? { ...desk2.position } : null,
    candles: desk2.candles,
    history: desk2.history,
    logs: desk2.logs,
    equity: desk2.equity
  };
}
function ingestTape(desk2, tape) {
  const next = cloneDesk(desk2);
  const candles = uniqueCandles(tape.candles).slice(-MAX_CANDLES);
  const last = candles[candles.length - 1];
  next.lastPrice = tape.lastPrice || last?.c || next.lastPrice;
  next.feed = tape.feed;
  if (!last) {
    next.candles = [];
    next.forming = next.lastPrice > 0 ? openCandle(nowMs(), next.lastPrice) : null;
  } else {
    const tfMs = intervalMs(next.interval);
    if (nowMs() - last.t >= tfMs) {
      next.candles = candles;
      next.forming = openCandle(nowMs(), next.lastPrice || last.c);
    } else {
      next.candles = candles.slice(0, -1);
      next.forming = applyTick(last, next.lastPrice || last.c);
    }
  }
  if (next.logs.length === 0) {
    const tag = tape.feed === "bybit" ? "Bybit book" : tape.feed === "public" ? "Public tape (Bybit blocked here)" : "Simulated tape";
    pushLog(next, "info", `${tag} \xB7 ${next.venue === "spot" ? "spot" : "USDT-M perp"} ${next.symbol}`);
  }
  return maybeStops(rescaleOpenBracket(next));
}
function trackSeen(desk2) {
  const px = desk2.lastPrice;
  if (px <= 0) return;
  const pos = desk2.position;
  if (pos) {
    desk2.position = {
      ...pos,
      seenHi: Math.max(pos.seenHi ?? px, px),
      seenLo: Math.min(pos.seenLo ?? px, px)
    };
  }
  if (desk2.venue === "spot" && desk2.baseQty > 0) {
    desk2.spotSeenHi = Math.max(desk2.spotSeenHi ?? px, px);
    desk2.spotSeenLo = Math.min(desk2.spotSeenLo ?? px, px);
  }
}
function stopHit(desk2, sl) {
  const px = desk2.lastPrice;
  if (desk2.venue === "spot") return desk2.baseQty > 0 && Math.min(desk2.spotSeenLo ?? px, px) <= sl;
  const pos = desk2.position;
  if (!pos) return false;
  return pos.side === "buy" ? Math.min(pos.seenLo ?? px, px) <= sl : Math.max(pos.seenHi ?? px, px) >= sl;
}
function maybeStopLoss(desk2) {
  const sl = stopPrice(desk2);
  if (sl == null || !stopHit(desk2, sl)) return desk2;
  if (desk2.venue === "spot") {
    flattenSpot(desk2, "bot", "stop-loss", "stop", sl);
    return desk2;
  }
  closeLinear(desk2, "bot", "stop-loss", "stop", sl);
  return desk2;
}
function takeHit(desk2, tp) {
  const pos = desk2.position;
  if (!pos) return false;
  const px = desk2.lastPrice;
  return pos.side === "buy" ? Math.max(pos.seenHi ?? px, px) >= tp : Math.min(pos.seenLo ?? px, px) <= tp;
}
function maybeTakeProfit(desk2) {
  if (desk2.venue !== "linear" || !desk2.position) return desk2;
  const tp = takePrice(desk2);
  if (tp == null || !takeHit(desk2, tp)) return desk2;
  closeLinear(desk2, "bot", "take-profit", "tp", tp);
  return desk2;
}
function trailSpot(desk2, closed) {
  if (desk2.baseQty <= 0 || desk2.avgCost <= 0) return desk2;
  const pct = Math.max(desk2.config.stopLossPct ?? 0.015, 7e-3);
  const risk = desk2.avgCost * pct;
  if (risk <= 0 || (closed.c - desk2.avgCost) / risk < 0.8) return desk2;
  const be = desk2.avgCost * (1 + SPOT_FEE * 2.4);
  if (!desk2.trailStop || desk2.trailStop < be) {
    desk2.trailStop = be;
    desk2.spotSeenHi = desk2.lastPrice;
    desk2.spotSeenLo = desk2.lastPrice;
    pushLog(desk2, "info", "Spot stop locked at breakeven + fees (closed bar)");
  }
  return desk2;
}
function maybeTrailOnClose(desk2, closed) {
  if (desk2.venue === "spot") return trailSpot(desk2, closed);
  const pos = desk2.position;
  if (desk2.venue !== "linear" || !pos?.stop || !pos.qty) return desk2;
  const risk = pos.risk && pos.risk > 0 ? pos.risk : Math.abs(pos.entry - pos.stop);
  if (risk <= 0) return desk2;
  const move = pos.side === "buy" ? closed.c - pos.entry : pos.entry - closed.c;
  const r = move / risk;
  if (r < 0.8) return desk2;
  const buf = pos.entry * LINEAR_FEE * 2.4;
  const be = pos.side === "buy" ? pos.entry + buf : pos.entry - buf;
  const fresh = { seenHi: desk2.lastPrice, seenLo: desk2.lastPrice };
  if (pos.side === "buy" && pos.stop < be) {
    desk2.position = { ...pos, stop: be, ...fresh };
    pushLog(desk2, "info", "Stop locked at breakeven + fees (closed bar)");
  } else if (pos.side === "sell" && pos.stop > be) {
    desk2.position = { ...pos, stop: be, ...fresh };
    pushLog(desk2, "info", "Stop locked at breakeven + fees (closed bar)");
  }
  return desk2;
}
function maybeSpotTake(desk2) {
  if (desk2.venue !== "spot" || desk2.baseQty <= 0 || desk2.avgCost <= 0) return desk2;
  const pct = Math.max(desk2.config.stopLossPct ?? 0.015, 7e-3);
  const dist = desk2.avgCost * pct;
  const r = Math.max(1.5, desk2.config.takeProfitR ?? 1.5);
  const tp = desk2.avgCost + dist * r;
  const hi = desk2.forming ? Math.max(desk2.forming.h, desk2.lastPrice) : desk2.lastPrice;
  if (hi < tp) return desk2;
  flattenSpot(desk2, "bot", "take-profit", "tp", tp);
  return desk2;
}
function maybeMaxHold(desk2) {
  const pos = desk2.position;
  if (desk2.venue !== "linear" || !pos) return desk2;
  if (!pos.openedAt) {
    desk2.position = { ...pos, openedAt: nowMs() };
    return desk2;
  }
  const holdMin = desk2.config.maxHoldMin ?? 5;
  if (holdMin <= 0 || nowMs() - pos.openedAt < holdMin * 60 * 1e3) return desk2;
  closeLinear(desk2, "bot", `max hold ${holdMin}m`, "close");
  return desk2;
}
function maybeBreakeven(desk2) {
  const pos = desk2.position;
  if (desk2.venue !== "linear" || !pos) return desk2;
  const move = pos.side === "buy" ? desk2.lastPrice - pos.entry : pos.entry - desk2.lastPrice;
  const need = pos.risk && pos.risk > 0 ? pos.risk : pos.entry * 22e-4;
  if (move < need) return desk2;
  const f = LINEAR_FEE;
  const be = pos.side === "buy" ? pos.entry * (1 + f) / (1 - f) : pos.entry * (1 - f) / (1 + f);
  const fresh = { seenHi: desk2.lastPrice, seenLo: desk2.lastPrice };
  if (pos.side === "buy" && (pos.stop == null || pos.stop < be)) {
    desk2.position = { ...pos, stop: be, ...fresh };
    pushLog(desk2, "info", "Stop moved to breakeven after 1R");
  } else if (pos.side === "sell" && (pos.stop == null || pos.stop > be)) {
    desk2.position = { ...pos, stop: be, ...fresh };
    pushLog(desk2, "info", "Stop moved to breakeven after 1R");
  }
  return desk2;
}
function maybeStops(desk2) {
  trackSeen(desk2);
  return maybeLiquidate(maybeTakeProfit(maybeSpotTake(maybeStopLoss(maybeBreakeven(maybeMaxHold(desk2))))));
}
function maybeLiquidate(desk2) {
  if (desk2.venue !== "linear" || !desk2.position) return desk2;
  const liq = liqPrice(desk2);
  if (liq == null) return desk2;
  const pos = desk2.position;
  const hit = pos.side === "buy" ? desk2.lastPrice <= liq : desk2.lastPrice >= liq;
  if (!hit) return desk2;
  closeLinear(desk2, "bot", "liquidation", "liq");
  desk2.botOn = false;
  return desk2;
}
function say(desk2, text) {
  setBotNote(text);
  if (desk2.logs[0]?.text !== text) pushLog(desk2, "info", text);
}
function tapeNote(desk2, extra) {
  const px = closes(desk2.candles);
  const r = rsi(px, 14);
  const e = lastEma(px, 50);
  const lastPx = px[px.length - 1];
  const bias = e != null && lastPx != null && lastPx > e ? "uptrend" : "downtrend";
  const rsiTxt = r == null ? "RSI warming up" : `RSI ${r.toFixed(1)}`;
  return `${extra} \xB7 ${rsiTxt} \xB7 ${bias}`;
}
function onNewBar(desk2, closed) {
  let next = cloneDesk(desk2);
  if (closed.t <= next.lastBarT) return next;
  next.lastBarT = closed.t;
  rollDay(next);
  if (closed.c != null) next = maybeTrailOnClose(next, { c: closed.c });
  if (!next.botOn) return next;
  const halt = riskHalt(next);
  if (halt) {
    pushLog(next, "risk", halt);
    next.botOn = false;
    return next;
  }
  next.config = autoTune(next);
  const lock = entryGate(next);
  if (lock) {
    say(next, lock);
    return next;
  }
  const held = next.venue === "spot" && next.baseQty > 0 ? { side: "buy", qty: next.baseQty, entry: next.avgCost, margin: next.baseQty * next.avgCost } : next.position;
  const signal = evaluate(next.config.strategy, next.candles, {
    venue: next.venue,
    position: held,
    losses: next.consecutiveLosses
  });
  if (!signal || signal.strength < next.config.minStrength) {
    say(next, tapeNote(next, next.config.strategy === "trend_rsi" ? trendWait(next.candles) : "With the trend only"));
    return next;
  }
  const trendN = next.config.trendEma ?? 0;
  if (!signal.exit && trendN > 0) {
    const ema = lastEma(closes(next.candles), trendN);
    const px = next.candles[next.candles.length - 1]?.c ?? 0;
    if (ema != null && (signal.side === "buy" && px < ema || signal.side === "sell" && px > ema)) {
      say(next, tapeNote(next, `Against the EMA${trendN} trend \u2014 skipped`));
      return next;
    }
  }
  if (!signal.exit && nowMs() - next.lastSignalAt < next.config.cooldownSec * 1e3) {
    say(next, tapeNote(next, "Cooldown"));
    return next;
  }
  next.lastSignalAt = nowMs();
  setBotNote(signal.reason ?? "Entering");
  pushLog(next, "signal", `${signal.side.toUpperCase()} \xB7 ${signal.reason}`);
  return execute(next, signal.side, "bot", signal.reason);
}
function scanBar(desk2, force = false) {
  if (!desk2.botOn) return desk2;
  const last = desk2.candles[desk2.candles.length - 1];
  if (!last) {
    const next2 = cloneDesk(desk2);
    pushLog(next2, "info", "Autopilot on \u2014 waiting for market tape.");
    return next2;
  }
  const next = cloneDesk(desk2);
  if (force) next.lastBarT = Math.min(next.lastBarT, last.t - 1);
  const before = next.history[0]?.id ?? "";
  const scanned = onNewBar(next, last);
  if (force && (scanned.history[0]?.id ?? "") === before) {
    const px = closes(scanned.candles);
    const r = rsi(px, 14);
    const e = lastEma(px, 50);
    const lastPx = px[px.length - 1];
    const bias = e != null && lastPx != null && lastPx > e ? "uptrend" : "downtrend";
    const rsiTxt = r == null ? "warming up" : `RSI ${r.toFixed(1)}`;
    pushLog(scanned, "info", `No setup \u2014 ${rsiTxt} \xB7 ${bias}. Next 1m close is taken automatically.`);
  }
  return scanned;
}
function armDesk(desk2) {
  const next = cloneDesk(desk2);
  next.botOn = true;
  rollDay(next);
  if (next.consecutiveLosses >= next.config.maxConsecutiveLosses) {
    next.consecutiveLosses = 0;
    pushLog(next, "risk", "Loss streak cleared by turning Autopilot on");
  }
  pushLog(next, "info", "Autopilot on \u2014 bot enters by itself. Scanning last close.");
  return scanBar(next, true);
}
function patchConfig(desk2, patch) {
  return { ...desk2, config: { ...desk2.config, ...patch } };
}
function resetDesk(desk2) {
  const keep = { venue: desk2.venue, symbol: desk2.symbol, interval: desk2.interval, config: desk2.config, feed: desk2.feed };
  const next = emptyDesk(desk2.venue);
  return {
    ...next,
    ...keep,
    config: { ...desk2.config },
    logs: [
      {
        id: uid("log"),
        t: nowMs(),
        kind: "info",
        text: `Reset ${desk2.venue} desk \xB7 ${START_CASH.toLocaleString()} USDT`
      }
    ]
  };
}

// src/server/bybit.ts
import { createHmac } from "node:crypto";
var PUBLIC = "https://api.bybit.com";
var HOST = { demo: "https://api-demo.bybit.com", live: "https://api.bybit.com" };
async function getJson(url, init, timeoutMs = 1e4) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ac.signal });
    return { status: res.status, text: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}
async function klines(symbol, interval, limit = 200) {
  const { text } = await getJson(
    `${PUBLIC}/v5/market/kline?category=linear&symbol=${symbol}&interval=${interval}&limit=${limit}`
  );
  const j = JSON.parse(text);
  if (j.retCode !== 0 || !j.result?.list?.length) throw new Error(`\u0441\u0432\u0435\u0447\u0438: ${j.retMsg || "\u043F\u0443\u0441\u0442\u043E\u0439 \u043E\u0442\u0432\u0435\u0442"}`);
  const candles = uniqueCandles(
    j.result.list.map((r) => ({ t: Number(r[0]), o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]) }))
  );
  const last = candles[candles.length - 1];
  return { candles, lastPrice: last.c, feed: "bybit" };
}
async function instrument(symbol) {
  const { text } = await getJson(`${PUBLIC}/v5/market/instruments-info?category=linear&symbol=${symbol}`);
  const j = JSON.parse(text);
  const row = j.result?.list?.[0];
  if (j.retCode !== 0 || !row) throw new Error(`\u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442 ${symbol}: ${j.retMsg}`);
  return {
    tickSize: Number(row.priceFilter?.tickSize ?? 0.1),
    qtyStep: Number(row.lotSizeFilter?.qtyStep ?? 1e-3),
    minQty: Number(row.lotSizeFilter?.minOrderQty ?? 1e-3),
    minNotional: Number(row.lotSizeFilter?.minNotionalValue ?? 5)
  };
}
async function signed(net, keys, method, path, params) {
  const ts = Date.now().toString();
  const recv = "10000";
  const qs = new URLSearchParams(Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)]))).toString();
  const body = method === "POST" ? JSON.stringify(params) : "";
  const sign = createHmac("sha256", keys.apiSecret).update(ts + keys.apiKey + recv + (method === "GET" ? qs : body)).digest("hex");
  const url = `${HOST[net]}${path}${method === "GET" && qs ? `?${qs}` : ""}`;
  const { status, text } = await getJson(url, {
    method,
    headers: {
      "X-BAPI-API-KEY": keys.apiKey,
      "X-BAPI-SIGN": sign,
      "X-BAPI-TIMESTAMP": ts,
      "X-BAPI-RECV-WINDOW": recv,
      "content-type": "application/json"
    },
    body: method === "POST" ? body : void 0
  });
  try {
    const j = JSON.parse(text);
    return { retCode: j.retCode ?? -1, retMsg: j.retMsg ?? "", result: j.result };
  } catch {
    return { retCode: -1, retMsg: `\u043E\u0442\u0432\u0435\u0442 ${status}: ${text.slice(0, 120)}` };
  }
}
function floorStep(x, step) {
  const n = Math.floor(x / step + 1e-9);
  return Number((n * step).toFixed(Math.max(0, Math.ceil(-Math.log10(step)))));
}
function roundTick(x, tick) {
  const d = Math.max(0, Math.ceil(-Math.log10(tick)));
  return (Math.round(x / tick) * tick).toFixed(d);
}

// src/server/mirror.ts
var LIVE_MIN_TRADES = 20;
function freshMirror() {
  return { mode: "off", balanceCap: 0, keys: {}, seen: [], demo: { trades: 0, pnl: 0 }, halted: "", msg: "", lastEquity: 0, ratio: 0 };
}
var unlocked = (m) => m.demo.trades >= LIVE_MIN_TRADES && m.demo.pnl > 0;
var instCache = /* @__PURE__ */ new Map();
async function inst(symbol) {
  let i = instCache.get(symbol);
  if (!i) {
    i = await instrument(symbol);
    instCache.set(symbol, i);
  }
  return i;
}
async function walletEquity(net, keys) {
  const r = await signed(
    net,
    keys,
    "GET",
    "/v5/account/wallet-balance",
    { accountType: "UNIFIED" }
  );
  if (r.retCode !== 0) throw new Error(r.retMsg || "\u0431\u0430\u043B\u0430\u043D\u0441 \u043D\u0435 \u043F\u0440\u043E\u0447\u0438\u0442\u0430\u043D");
  const row = r.result?.list?.[0] ?? {};
  return { equity: Number(row.totalEquity ?? 0), available: Number(row.totalAvailableBalance ?? 0) };
}
async function bybitPosition(net, keys, symbol) {
  const r = await signed(net, keys, "GET", "/v5/position/list", { category: "linear", symbol });
  if (r.retCode !== 0) throw new Error(r.retMsg || "\u043F\u043E\u0437\u0438\u0446\u0438\u044F \u043D\u0435 \u043F\u0440\u043E\u0447\u0438\u0442\u0430\u043D\u0430");
  const row = (r.result?.list ?? []).find((p) => Number(p.size) > 0);
  if (!row) return { side: null, size: 0 };
  return { side: String(row.side).toLowerCase() === "buy" ? "buy" : "sell", size: Number(row.size) };
}
async function checkKeys(net, keys, symbol) {
  const problems = [];
  const w = await walletEquity(net, keys);
  if (!(w.equity > 0)) problems.push(`\u043D\u0430 ${net === "live" ? "\u043E\u0441\u043D\u043E\u0432\u043D\u043E\u043C" : "\u0434\u0435\u043C\u043E"}-\u0441\u0447\u0451\u0442\u0435 \u043D\u0435\u0442 \u0441\u0440\u0435\u0434\u0441\u0442\u0432`);
  const pos = await signed(net, keys, "GET", "/v5/position/list", { category: "linear", symbol });
  if (pos.retCode !== 0) problems.push("\u043D\u0435\u0442 \u0434\u043E\u0441\u0442\u0443\u043F\u0430 \u043A \u043F\u043E\u0437\u0438\u0446\u0438\u044F\u043C: " + pos.retMsg);
  else if ((pos.result?.list ?? []).some((p) => Number(p.positionIdx) > 0)) problems.push("\u0432\u043A\u043B\u044E\u0447\u0451\u043D \u0440\u0435\u0436\u0438\u043C Hedge \u2014 \u043D\u0443\u0436\u0435\u043D One-Way (\u043E\u0434\u043D\u043E\u0441\u0442\u043E\u0440\u043E\u043D\u043D\u0438\u0439)");
  if (net === "live") {
    const q = await signed(net, keys, "GET", "/v5/user/query-api", {});
    if (q.retCode === 0) {
      if ((q.result?.permissions?.Wallet ?? []).some((p) => /withdraw/i.test(p))) problems.push("\u0443 \u043A\u043B\u044E\u0447\u0430 \u0432\u043A\u043B\u044E\u0447\u0451\u043D \u0432\u044B\u0432\u043E\u0434 \u0441\u0440\u0435\u0434\u0441\u0442\u0432 \u2014 \u0441\u043E\u0437\u0434\u0430\u0439 \u043A\u043B\u044E\u0447 \u0431\u0435\u0437 \u0432\u044B\u0432\u043E\u0434\u0430");
      const ips = q.result?.ips ?? [];
      if (!ips.length || ips.includes("*")) problems.push("\u043A\u043B\u044E\u0447 \u043D\u0435 \u043F\u0440\u0438\u0432\u044F\u0437\u0430\u043D \u043A IP \u0441\u0435\u0440\u0432\u0435\u0440\u0430");
    }
  }
  return { equity: w.equity, problems };
}
async function mirrorFills(desk2, m, log2) {
  const seen = new Set(m.seen);
  const fresh = desk2.history.filter((t) => !seen.has(t.id)).reverse();
  if (!fresh.length) return;
  for (const t of fresh) {
    seen.add(t.id);
    m.seen = [...seen].slice(-400);
    if (m.mode === "off") continue;
    const keys = m.keys[m.mode];
    if (!keys) {
      m.msg = "\u043A\u043B\u044E\u0447\u0435\u0439 \u043D\u0435\u0442 \u2014 \u0441\u0434\u0435\u043B\u043A\u0430 \u043E\u0441\u0442\u0430\u043B\u0430\u0441\u044C \u0442\u043E\u043B\u044C\u043A\u043E \u0432 \u0431\u043E\u0442\u0435";
      continue;
    }
    if (m.halted && t.action === "open") {
      m.msg = `\u043E\u0440\u0434\u0435\u0440 \u043D\u0435 \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u0435\u043D: ${m.halted}`;
      continue;
    }
    try {
      await sendOne(desk2, t, m, m.mode, keys, log2);
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      m.halted = `\u043E\u0448\u0438\u0431\u043A\u0430 Bybit: ${err}`;
      m.msg = m.halted;
      log2(`Bybit: ${err}. \u041D\u043E\u0432\u044B\u0435 \u0432\u0445\u043E\u0434\u044B \u043D\u0430 \u0431\u0438\u0440\u0436\u0435 \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u044B, \u0437\u0430\u043A\u0440\u044B\u0442\u0438\u044F \u043F\u0440\u043E\u0434\u043E\u043B\u0436\u0430\u044E\u0442 \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u044F\u0442\u044C\u0441\u044F.`);
    }
  }
}
async function sendOne(desk2, t, m, net, keys, log2) {
  const i = await inst(t.symbol);
  const where = net === "live" ? "\u041E\u0421\u041D\u041E\u0412\u041D\u041E\u0419 \u0441\u0447\u0451\u0442" : "\u0434\u0435\u043C\u043E";
  const pos = await bybitPosition(net, keys, t.symbol);
  if (t.action === "open") {
    if (pos.side === t.side) {
      m.msg = "\u043D\u0430 Bybit \u0443\u0436\u0435 \u043E\u0442\u043A\u0440\u044B\u0442\u0430 \u0442\u0430\u043A\u0430\u044F \u043F\u043E\u0437\u0438\u0446\u0438\u044F \u2014 \u0432\u0445\u043E\u0434 \u043F\u0440\u043E\u043F\u0443\u0449\u0435\u043D";
      return;
    }
    if (pos.side) {
      m.msg = "\u043D\u0430 Bybit \u043E\u0442\u043A\u0440\u044B\u0442\u0430 \u043F\u043E\u0437\u0438\u0446\u0438\u044F \u0432 \u0434\u0440\u0443\u0433\u0443\u044E \u0441\u0442\u043E\u0440\u043E\u043D\u0443 \u2014 \u0432\u0445\u043E\u0434 \u043F\u0440\u043E\u043F\u0443\u0449\u0435\u043D, \u0437\u0430\u043A\u0440\u043E\u0439 \u0435\u0451 \u0432\u0440\u0443\u0447\u043D\u0443\u044E";
      log2(m.msg);
      return;
    }
    const w = await walletEquity(net, keys);
    m.lastEquity = w.equity;
    const base = m.balanceCap > 0 ? Math.min(m.balanceCap, w.equity) : w.equity;
    const paperEq = Math.max(1, equity(desk2));
    const ratio = base / paperEq;
    const qty = floorStep(t.qty * ratio, i.qtyStep);
    if (qty < i.minQty || qty * t.price < i.minNotional) {
      m.msg = `\u0432\u0445\u043E\u0434 \u043F\u0440\u043E\u043F\u0443\u0449\u0435\u043D: \u043E\u0442 \u0431\u0430\u043B\u0430\u043D\u0441\u0430 ${base.toFixed(2)} USDT \u0432\u044B\u0445\u043E\u0434\u0438\u0442 ${qty} ${t.symbol.replace("USDT", "")}, \u043C\u0435\u043D\u044C\u0448\u0435 \u043C\u0438\u043D\u0438\u043C\u0430\u043B\u044C\u043D\u043E\u0433\u043E \u043B\u043E\u0442\u0430`;
      log2(m.msg);
      return;
    }
    const lev = String(Math.max(1, Math.round(desk2.config.leverage)));
    const lr = await signed(net, keys, "POST", "/v5/position/set-leverage", { category: "linear", symbol: t.symbol, buyLeverage: lev, sellLeverage: lev });
    if (lr.retCode !== 0 && lr.retCode !== 110043) log2(`\u043F\u043B\u0435\u0447\u043E ${lev}x \u043D\u0435 \u0432\u044B\u0441\u0442\u0430\u0432\u043B\u0435\u043D\u043E: ${lr.retMsg}`);
    const o2 = await signed(net, keys, "POST", "/v5/order/create", {
      category: "linear",
      symbol: t.symbol,
      side: t.side === "buy" ? "Buy" : "Sell",
      orderType: "Market",
      qty: String(qty),
      positionIdx: 0
    });
    if (o2.retCode !== 0) throw new Error(`\u0432\u0445\u043E\u0434 \u043D\u0435 \u043F\u0440\u0438\u043D\u044F\u0442: ${o2.retMsg}`);
    m.ratio = qty / t.qty;
    const p = desk2.position;
    if (p?.stop || p?.take) {
      const ts = { category: "linear", symbol: t.symbol, tpslMode: "Full", positionIdx: 0 };
      if (p.stop) ts.stopLoss = roundTick(p.stop, i.tickSize);
      if (p.take) ts.takeProfit = roundTick(p.take, i.tickSize);
      const s = await signed(net, keys, "POST", "/v5/position/set-trading-stop", ts);
      if (s.retCode !== 0) log2(`\u0441\u0442\u043E\u043F/\u0442\u0435\u0439\u043A \u043D\u0430 \u0431\u0438\u0440\u0436\u0435 \u043D\u0435 \u0432\u044B\u0441\u0442\u0430\u0432\u043B\u0435\u043D\u044B: ${s.retMsg}`);
    }
    m.msg = `${where}: \u043E\u0442\u043A\u0440\u044B\u0442 ${t.side === "buy" ? "\u041B\u041E\u041D\u0413" : "\u0428\u041E\u0420\u0422"} ${qty} \u043F\u043E \u0440\u044B\u043D\u043A\u0443 (\u043E\u0442 \u0431\u0430\u043B\u0430\u043D\u0441\u0430 ${base.toFixed(2)} USDT)`;
    log2(m.msg);
    return;
  }
  if (!pos.side) {
    m.msg = "\u043D\u0430 Bybit \u043F\u043E\u0437\u0438\u0446\u0438\u0438 \u0443\u0436\u0435 \u043D\u0435\u0442 (\u0441\u0440\u0430\u0431\u043E\u0442\u0430\u043B \u0441\u0442\u043E\u043F/\u0442\u0435\u0439\u043A \u0431\u0438\u0440\u0436\u0438) \u2014 \u0437\u0430\u043A\u0440\u044B\u0442\u0438\u0435 \u043D\u0435 \u043D\u0443\u0436\u043D\u043E";
    countDemo(m, net, t);
    return;
  }
  if (pos.side === t.side) {
    m.msg = "\u043D\u0430 Bybit \u043F\u043E\u0437\u0438\u0446\u0438\u044F \u0432 \u0434\u0440\u0443\u0433\u0443\u044E \u0441\u0442\u043E\u0440\u043E\u043D\u0443 \u2014 \u0437\u0430\u043A\u0440\u044B\u0442\u0438\u0435 \u043D\u0435 \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u0435\u043D\u043E";
    log2(m.msg);
    return;
  }
  const o = await signed(net, keys, "POST", "/v5/order/create", {
    category: "linear",
    symbol: t.symbol,
    side: t.side === "buy" ? "Buy" : "Sell",
    orderType: "Market",
    qty: String(pos.size),
    reduceOnly: true,
    positionIdx: 0
  });
  if (o.retCode !== 0) throw new Error(`\u0437\u0430\u043A\u0440\u044B\u0442\u0438\u0435 \u043D\u0435 \u043F\u0440\u0438\u043D\u044F\u0442\u043E: ${o.retMsg}`);
  countDemo(m, net, t);
  m.msg = `${where}: \u043F\u043E\u0437\u0438\u0446\u0438\u044F ${pos.size} \u0437\u0430\u043A\u0440\u044B\u0442\u0430 (${t.reason ?? t.action})`;
  log2(m.msg);
}
function countDemo(m, net, t) {
  const mirrored = m.ratio > 0;
  m.ratio = 0;
  if (net !== "demo" || t.pnl == null || !mirrored) return;
  m.demo.trades += 1;
  m.demo.pnl += t.pnl;
}

// src/server/main.ts
var VERSION = "1.0.0";
var DATA = process.env.RIDGE_DATA || join(dirname(process.argv[1] || "."), "..", "data");
var PORT = Number(process.env.RIDGE_PORT || 8091);
var HOST2 = process.env.RIDGE_HOST || "127.0.0.1";
var POLL_MS = 3e3;
var DESK_FILE = join(DATA, "desk.json");
var MIRROR_FILE = join(DATA, "mirror.json");
function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}
function writeJson(file, obj, mode = 384) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj), { mode });
  renameSync(tmp, file);
}
function loadDesk() {
  const saved = readJson(DESK_FILE, null);
  const base = emptyDesk("linear");
  if (!saved) return { ...base, feed: "bybit" };
  return {
    ...base,
    ...saved,
    venue: "linear",
    symbol: saved.symbol && MARKET_MAP.has(saved.symbol) ? saved.symbol : "BTCUSDT",
    interval: "1",
    candles: [],
    forming: null,
    feed: "bybit",
    config: { ...base.config, ...saved.config ?? {} },
    history: saved.history ?? [],
    logs: saved.logs ?? [],
    equity: saved.equity?.length ? saved.equity : base.equity
  };
}
var desk = loadDesk();
var mirror = { ...freshMirror(), ...readJson(MIRROR_FILE, {}) };
mirror.seen = [.../* @__PURE__ */ new Set([...mirror.seen, ...desk.history.map((t) => t.id)])].slice(-400);
var lastOk = 0;
var lastErr = "";
var dirty = true;
function log(text) {
  desk = { ...desk, logs: [{ id: `log-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, t: Date.now(), kind: "info", text }, ...desk.logs].slice(0, 120) };
  dirty = true;
  console.log((/* @__PURE__ */ new Date()).toISOString(), text);
}
function save() {
  if (!dirty) return;
  const { candles: _c, forming: _f, ...rest } = desk;
  writeJson(DESK_FILE, { ...rest, history: desk.history.slice(0, 300), equity: desk.equity.slice(-300) });
  writeJson(MIRROR_FILE, mirror);
  dirty = false;
}
var mirrorBusy = false;
async function afterChange() {
  dirty = true;
  if (mirrorBusy) return;
  mirrorBusy = true;
  try {
    await mirrorFills(desk, mirror, log);
  } finally {
    mirrorBusy = false;
    dirty = true;
  }
}
function withTape(d, tape) {
  const prevT = d.lastBarT;
  let next = ingestTape(d, tape);
  const last = next.candles[next.candles.length - 1];
  if (last && last.t > prevT && prevT > 0) return onNewBar(next, last);
  if (last) next = { ...next, lastBarT: last.t };
  return next;
}
async function poll() {
  try {
    const tape = await klines(desk.symbol, desk.interval, 300);
    desk = withTape(desk, tape);
    lastOk = Date.now();
    lastErr = "";
    await afterChange();
  } catch (e) {
    lastErr = e instanceof Error ? e.message : String(e);
  }
}
function report(d) {
  const closed = d.history.filter((t) => t.pnl != null);
  const wins = closed.filter((t) => (t.pnl ?? 0) > 0);
  const losses = closed.filter((t) => (t.pnl ?? 0) <= 0);
  const sum = (xs) => xs.reduce((s, t) => s + (t.pnl ?? 0), 0);
  return {
    trades: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRate: closed.length ? wins.length / closed.length : 0,
    net: sum(closed),
    won: sum(wins),
    lost: sum(losses),
    avgWin: wins.length ? sum(wins) / wins.length : 0,
    avgLoss: losses.length ? sum(losses) / losses.length : 0,
    best: closed.length ? Math.max(...closed.map((t) => t.pnl ?? 0)) : 0,
    worst: closed.length ? Math.min(...closed.map((t) => t.pnl ?? 0)) : 0,
    fees: d.history.reduce((s, t) => s + (t.action === "open" ? 0 : t.fee), 0)
  };
}
function view() {
  const d = desk;
  const keyInfo = (n) => {
    const k = mirror.keys[n];
    return { has: Boolean(k?.apiKey), hint: k?.apiKey ? `\u2026${k.apiKey.slice(-4)}` : "" };
  };
  return {
    version: VERSION,
    lastOk,
    lastErr,
    symbol: d.symbol,
    price: d.lastPrice,
    botOn: d.botOn,
    cash: d.cash,
    startCash: d.startCash,
    equity: equity(d),
    sessionPnl: d.sessionPnl,
    tradesToday: d.tradesToday,
    consecutiveLosses: d.consecutiveLosses,
    day: d.day,
    position: d.position && { ...d.position, upnl: upnl(d), stopNow: stopPrice(d), takeNow: takePrice(d) },
    config: d.config,
    history: d.history.slice(0, 80),
    logs: d.logs.slice(0, 60),
    curve: d.equity.slice(-200),
    closes: d.candles.slice(-90).map((c) => c.c),
    report: report(d),
    options: {
      symbols: MARKETS.map((m) => ({ id: m.symbol, label: m.base, meme: MEME.has(m.symbol), digits: m.digits })),
      strategies: strategiesFor("linear").map((id) => ({ id, label: STRATEGY_META[id].label, blurb: STRATEGY_META[id].blurb })),
      leverage: LEVERAGE,
      stops: STOP_LOSS
    },
    mirror: {
      mode: mirror.mode,
      balanceCap: mirror.balanceCap,
      keys: { demo: keyInfo("demo"), live: keyInfo("live") },
      msg: mirror.msg,
      halted: mirror.halted,
      lastEquity: mirror.lastEquity,
      demo: { ...mirror.demo, need: LIVE_MIN_TRADES },
      unlocked: unlocked(mirror)
    }
  };
}
var LIMITS = {
  notional: [10, 1e6],
  leverage: [1, 20],
  stopLossPct: [0, 0.05],
  takeProfitR: [0.5, 5],
  riskPct: [2e-3, 0.03],
  minStrength: [0, 1],
  cooldownSec: [0, 3600],
  maxTrades: [1, 500],
  maxConsecutiveLosses: [1, 50],
  dailyLossLimit: [1, 1e6],
  stopMinPct: [1e-3, 0.05],
  stopMaxPct: [1e-3, 0.05],
  minTargetPct: [1e-3, 0.1],
  maxHoldMin: [0, 1440],
  trendEma: [0, 300]
};
var RECOMMENDED = {
  strategy: "majority",
  stopLossPct: 0,
  takeProfitR: 1.5,
  cooldownSec: 300,
  minStrength: 0.62,
  stopMinPct: 8e-3,
  stopMaxPct: 0.012,
  minTargetPct: 0.015,
  maxHoldMin: 120,
  trendEma: 200
};
function validConfig(x) {
  const out = {};
  for (const [k, v] of Object.entries(x)) {
    if (k === "strategy") {
      if (!(String(v) in STRATEGY_META)) return "\u043D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u043D\u0430\u044F \u0441\u0442\u0440\u0430\u0442\u0435\u0433\u0438\u044F";
      out.strategy = String(v);
      continue;
    }
    const lim = LIMITS[k];
    if (!lim) continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < lim[0] || n > lim[1]) return `${k}: \u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u043E ${lim[0]}\u2026${lim[1]}`;
    out[k] = n;
  }
  return out;
}
function send(res, code, obj) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = "";
    req.on("data", (c) => {
      d += c;
      if (d.length > 1e5) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(d ? JSON.parse(d) : {});
      } catch {
        reject(new Error("\u043D\u0435 JSON"));
      }
    });
    req.on("error", reject);
  });
}
async function handle(method, path, body) {
  if (method === "GET" && path === "/state") return [200, view()];
  if (method !== "POST") return [404, { error: "\u043D\u0435\u0442 \u0442\u0430\u043A\u043E\u0433\u043E \u0430\u0434\u0440\u0435\u0441\u0430" }];
  switch (path) {
    case "/config": {
      const v = validConfig({ ...body.recommended ? RECOMMENDED : {}, ...body.patch ?? {} });
      if (typeof v === "string") return [400, { error: v }];
      desk = patchConfig(desk, v);
      log(`\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u044B: ${Object.entries(v).map(([k, x]) => `${k}=${x}`).join(", ")}`);
      return [200, view()];
    }
    case "/bot": {
      if (body.on) desk = armDesk(desk);
      else {
        desk = { ...desk, botOn: false };
        log("\u0410\u0432\u0442\u043E\u043F\u0438\u043B\u043E\u0442 \u0432\u044B\u043A\u043B\u044E\u0447\u0435\u043D");
      }
      await afterChange();
      return [200, view()];
    }
    case "/manual": {
      const side = body.side === "buy" || body.side === "sell" ? body.side : null;
      if (!side) return [400, { error: "side: buy \u0438\u043B\u0438 sell" }];
      desk = execute(desk, side, "manual", "\u0440\u0443\u0447\u043D\u0430\u044F \u0441\u0434\u0435\u043B\u043A\u0430 \u0438\u0437 \u043F\u0430\u043D\u0435\u043B\u0438");
      await afterChange();
      return [200, view()];
    }
    case "/flatten": {
      desk = closePosition(desk);
      await afterChange();
      return [200, view()];
    }
    case "/reset": {
      if (desk.position) return [400, { error: "\u0441\u043D\u0430\u0447\u0430\u043B\u0430 \u0437\u0430\u043A\u0440\u043E\u0439 \u043F\u043E\u0437\u0438\u0446\u0438\u044E" }];
      desk = { ...resetDesk(desk), feed: "bybit" };
      dirty = true;
      return [200, view()];
    }
    case "/symbol": {
      const symbol = String(body.symbol ?? "");
      if (!MARKET_MAP.has(symbol)) return [400, { error: "\u044D\u0442\u043E\u0439 \u043F\u0430\u0440\u044B \u043D\u0435\u0442 \u0432 \u0441\u043F\u0438\u0441\u043A\u0435" }];
      if (symbol === desk.symbol) return [200, view()];
      if (desk.position) return [400, { error: "\u0441\u043D\u0430\u0447\u0430\u043B\u0430 \u0437\u0430\u043A\u0440\u043E\u0439 \u043F\u043E\u0437\u0438\u0446\u0438\u044E \u2014 \u043F\u0430\u0440\u0430 \u043C\u0435\u043D\u044F\u0435\u0442\u0441\u044F \u0442\u043E\u043B\u044C\u043A\u043E \u0431\u0435\u0437 \u043E\u0442\u043A\u0440\u044B\u0442\u043E\u0439 \u0441\u0434\u0435\u043B\u043A\u0438" }];
      try {
        await instrument(symbol);
      } catch (e) {
        return [400, { error: `Bybit \u043D\u0435 \u0437\u043D\u0430\u0435\u0442 \u043F\u0430\u0440\u0443 ${symbol}: ${e instanceof Error ? e.message : e}` }];
      }
      const prev = desk.symbol;
      desk = { ...desk, symbol, candles: [], forming: null, lastPrice: 0, lastBarT: 0 };
      log(`\u041F\u0430\u0440\u0430 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0430: ${prev} \u2192 ${symbol}. \u0411\u043E\u0442 \u043D\u0430\u0447\u043D\u0451\u0442 \u0441 \u043D\u043E\u0432\u044B\u0445 \u0441\u0432\u0435\u0447\u0435\u0439.`);
      await poll();
      return [200, view()];
    }
    case "/mirror":
      return mirrorRoute(body);
  }
  return [404, { error: "\u043D\u0435\u0442 \u0442\u0430\u043A\u043E\u0433\u043E \u0430\u0434\u0440\u0435\u0441\u0430" }];
}
async function mirrorRoute(b) {
  const net = b.net === "live" || b.mode === "live" ? "live" : "demo";
  if (typeof b.balanceCap === "number" || typeof b.balanceCap === "string") {
    const cap = Number(b.balanceCap);
    if (!Number.isFinite(cap) || cap < 0) return [400, { error: "\u043B\u0438\u043C\u0438\u0442 \u0431\u0430\u043B\u0430\u043D\u0441\u0430: \u0447\u0438\u0441\u043B\u043E \u2265 0" }];
    mirror.balanceCap = cap;
  }
  if (b.clearHalt) mirror.halted = "";
  const keys = { ...mirror.keys[net] ?? { apiKey: "", apiSecret: "" } };
  if (typeof b.apiKey === "string" && b.apiKey.trim()) keys.apiKey = b.apiKey.trim();
  if (typeof b.apiSecret === "string" && b.apiSecret.trim()) keys.apiSecret = b.apiSecret.trim();
  if (b.mode === "off") {
    mirror.mode = "off";
    log("\u041E\u0442\u043F\u0440\u0430\u0432\u043A\u0430 \u043D\u0430 Bybit \u0432\u044B\u043A\u043B\u044E\u0447\u0435\u043D\u0430, \u0431\u043E\u0442 \u0442\u043E\u0440\u0433\u0443\u0435\u0442 \u0442\u043E\u043B\u044C\u043A\u043E \u043D\u0430 \u0431\u0443\u043C\u0430\u0433\u0435");
    dirty = true;
    return [200, view()];
  }
  if (b.mode === "live" && !unlocked(mirror)) {
    return [400, { error: `\u043E\u0441\u043D\u043E\u0432\u043D\u043E\u0439 \u0441\u0447\u0451\u0442 \u043E\u0442\u043A\u0440\u043E\u0435\u0442\u0441\u044F \u043F\u043E\u0441\u043B\u0435 ${LIVE_MIN_TRADES} \u0441\u0434\u0435\u043B\u043E\u043A \u043D\u0430 \u0434\u0435\u043C\u043E \u0441 \u0438\u0442\u043E\u0433\u043E\u043C \u0432 \u043F\u043B\u044E\u0441 (\u0441\u0435\u0439\u0447\u0430\u0441 ${mirror.demo.trades}, \u0438\u0442\u043E\u0433 ${mirror.demo.pnl.toFixed(2)})`, state: view() }];
  }
  if (b.check || b.mode === "demo" || b.mode === "live") {
    if (!keys.apiKey || !keys.apiSecret) return [400, { error: "\u0432\u0432\u0435\u0434\u0438 API Key \u0438 Secret" }];
    let chk;
    try {
      chk = await checkKeys(net, keys, desk.symbol);
    } catch (e) {
      return [400, { error: `\u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0430 \u043A\u043B\u044E\u0447\u0435\u0439 \u043D\u0435 \u043F\u0440\u043E\u0448\u043B\u0430: ${e instanceof Error ? e.message : e}` }];
    }
    mirror.keys[net] = keys;
    mirror.lastEquity = chk.equity;
    dirty = true;
    if (b.mode === "demo" || b.mode === "live") {
      if (chk.problems.length) return [400, { error: `\u0441\u043D\u0430\u0447\u0430\u043B\u0430 \u043F\u043E\u043F\u0440\u0430\u0432\u044C \u043D\u0430 Bybit: ${chk.problems.join("; ")}`, check: chk, state: view() }];
      if (desk.position) return [400, { error: "\u0443 \u0431\u043E\u0442\u0430 \u043E\u0442\u043A\u0440\u044B\u0442\u0430 \u043F\u043E\u0437\u0438\u0446\u0438\u044F \u2014 \u0432\u043A\u043B\u044E\u0447\u0438 \u043E\u0442\u043F\u0440\u0430\u0432\u043A\u0443, \u043A\u043E\u0433\u0434\u0430 \u043E\u043D\u0430 \u0437\u0430\u043A\u0440\u043E\u0435\u0442\u0441\u044F", check: chk, state: view() }];
      mirror.mode = b.mode;
      mirror.halted = "";
      log(`\u0421\u0434\u0435\u043B\u043A\u0438 \u0431\u043E\u0442\u0430 \u0442\u0435\u043F\u0435\u0440\u044C \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u044F\u044E\u0442\u0441\u044F \u043D\u0430 ${b.mode === "live" ? "\u041E\u0421\u041D\u041E\u0412\u041D\u041E\u0419 \u0441\u0447\u0451\u0442 Bybit (\u0440\u0435\u0430\u043B\u044C\u043D\u044B\u0435 \u0434\u0435\u043D\u044C\u0433\u0438)" : "\u0434\u0435\u043C\u043E-\u0441\u0447\u0451\u0442 Bybit"}`);
    }
    return [200, { ...view(), check: chk }];
  }
  if (keys.apiKey && keys.apiSecret) mirror.keys[net] = keys;
  dirty = true;
  return [200, view()];
}
function start() {
  mkdirSync(DATA, { recursive: true });
  createServer(async (req, res) => {
    try {
      const body = req.method === "POST" ? await readBody(req) : {};
      const [code, obj] = await handle(req.method || "GET", (req.url || "/").split("?")[0], body);
      send(res, code, obj);
      save();
    } catch (e) {
      send(res, 500, { error: e instanceof Error ? e.message : String(e) });
    }
  }).listen(PORT, HOST2, () => console.log(`Ridge ${VERSION} on ${HOST2}:${PORT}, data ${DATA}`));
  const loop = async () => {
    await poll();
    save();
    setTimeout(loop, POLL_MS);
  };
  void loop();
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      dirty = true;
      save();
      process.exit(0);
    });
  }
}
if (process.env.RIDGE_NO_START !== "1") start();
export {
  RECOMMENDED,
  VERSION,
  handle,
  poll,
  start
};
