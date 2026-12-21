import { nowMs } from "./clock";
import { DEFAULT_LINEAR, DEFAULT_SPOT, LINEAR_FEE, SPOT_FEE, START_CASH, fmtPx, getMarket, intervalMs } from "./markets";
import { uid } from "./math";
import { applyTick, openCandle, stepPrice, uniqueCandles } from "./market";
import { closes, lastEma, rsi, atr } from "./indicators";
import { setBotNote } from "./note";
import { evaluate, trendWait } from "./strategies";
import { autoTune, entryGate } from "./filters";
import type { BotConfig, BotLog, Desk, Side, Tape, Trade, Venue } from "./types";

const MAX_CANDLES = 320; // EMA200 trend filter needs 200+ closed candles
const MAX_HISTORY = 120;
const MAX_LOGS = 80;
const MAX_EQUITY = 160;

export function emptyDesk(venue: Venue): Desk {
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
    feed: "sim",
  };
}

function pushLog(desk: Desk, kind: BotLog["kind"], text: string): void {
  desk.logs = [{ id: uid("log"), t: nowMs(), kind, text }, ...desk.logs].slice(0, MAX_LOGS);
}

export function equity(desk: Desk): number {
  if (desk.venue === "spot") return desk.cash + desk.baseQty * desk.lastPrice;
  const pos = desk.position;
  if (!pos) return desk.cash;
  return desk.cash + pos.margin + upnl(desk);
}

export function upnl(desk: Desk): number {
  const pos = desk.position;
  if (!pos || desk.lastPrice <= 0) return 0;
  return pos.side === "buy"
    ? (desk.lastPrice - pos.entry) * pos.qty
    : (pos.entry - desk.lastPrice) * pos.qty;
}

export function liqPrice(desk: Desk): number | null {
  const pos = desk.position;
  if (!pos || desk.venue !== "linear") return null;
  const buf = 0.9 / Math.max(1, desk.config.leverage);
  return pos.side === "buy" ? pos.entry * (1 - buf) : pos.entry * (1 + buf);
}

export function stopPrice(desk: Desk): number | null {
  const pos = desk.position;
  if (desk.venue === "linear") {
    if (!pos) return null;
    if (pos.stop && pos.stop > 0) return pos.stop;
  }
  const pct = Math.max(0, desk.config.stopLossPct ?? 0);
  if (pct <= 0) {
    if (pos?.stop && pos.stop > 0) return pos.stop;
    return null;
  }
  if (desk.venue === "spot") {
    if (desk.baseQty <= 0 || desk.avgCost <= 0) return null;
    const pct = Math.max(desk.config.stopLossPct ?? 0.015, 0.007);
    const base = desk.avgCost * (1 - pct);
    const trailed = desk.trailStop && desk.trailStop > 0 ? desk.trailStop : 0;
    return Math.max(base, trailed);
  }
  if (!pos) return null;
  return pos.side === "buy" ? pos.entry * (1 - pct) : pos.entry * (1 + pct);
}

export function takePrice(desk: Desk): number | null {
  const pos = desk.position;
  if (!pos) return null;
  if (pos.take && pos.take > 0) return pos.take;
  const r = desk.config.takeProfitR ?? 0;
  if (r <= 0) return null;
  const sl = stopPrice(desk);
  if (sl == null) return null;
  const dist = Math.abs(pos.entry - sl);
  if (dist <= 0) return null;
  return pos.side === "buy" ? pos.entry + dist * r : pos.entry - dist * r;
}

/** Stop presets from the ticket (0.5%…5%) are used as-is; smaller values mean "auto scalp stop". */
const FIXED_STOP_MIN = 0.005;

function brackets(desk: Desk, side: Side, price: number): { stop: number; take: number; dist: number } {
  const last = desk.candles[desk.candles.length - 1];
  const fixed = desk.config.stopLossPct ?? 0;
  let dist: number;
  if (fixed >= FIXED_STOP_MIN) {
    dist = price * fixed;
  } else {
    const floor = price * (desk.config.stopMinPct ?? 0.0015);
    const cap = price * Math.max(desk.config.stopMaxPct ?? 0.0022, desk.config.stopMinPct ?? 0.0015);
    dist = (floor + cap) / 2;
    if (last && side === "sell") dist = Math.max(dist, last.h - price + price * 0.0002);
    if (last && side === "buy") dist = Math.max(dist, price - last.l + price * 0.0002);
    dist = Math.min(cap, Math.max(floor, dist));
  }
  const r = desk.config.takeProfitR > 0 ? desk.config.takeProfitR : 1.2;
  // never aim below ~2.5x the round-trip fee, or a "win" loses money
  const reward = Math.max(dist * r, price * (desk.config.minTargetPct ?? 0.0028));
  if (side === "buy") return { stop: price - dist, take: price + reward, dist };
  return { stop: price + dist, take: price - reward, dist };
}

function rescaleOpenBracket(desk: Desk): Desk {
  const pos = desk.position;
  // Only positions saved by an old version without brackets get them here. A live position's
  // stop must never be moved back (it may already sit at breakeven).
  if (!pos || desk.venue !== "linear" || pos.entry <= 0 || (pos.stop != null && pos.stop > 0)) return desk;
  const next = brackets(desk, pos.side, pos.entry);
  const px = desk.lastPrice;
  if (pos.side === "buy" && (next.stop >= px || next.take <= pos.entry)) return desk;
  if (pos.side === "sell" && (next.stop <= px || next.take >= pos.entry)) return desk;
  const tighter =
    pos.stop != null &&
    (pos.side === "buy" ? pos.stop >= next.stop : pos.stop <= next.stop);
  if (tighter && pos.take === next.take) return desk;
  if (pos.stop === next.stop && pos.take === next.take) return desk;
  return { ...desk, position: { ...pos, stop: next.stop, take: next.take, risk: next.dist, seenHi: px, seenLo: px } };
}

function sizeNotional(desk: Desk, price: number, dist: number): number {
  const eq = Math.max(0, equity(desk));
  const risk = eq * Math.max(0.002, desk.config.riskPct ?? 0.01);
  const fromRisk = dist > 0 ? (risk / dist) * price : desk.config.notional;
  const lev = Math.max(1, desk.config.leverage);
  const cap = Math.min(desk.config.notional, desk.cash * lev * 0.9);
  return Math.max(10, Math.min(fromRisk, cap));
}

function record(desk: Desk, trade: Trade, pnl?: number): void {
  if (pnl != null) {
    desk.sessionPnl += pnl;
    if (pnl < 0) desk.consecutiveLosses += 1;
    else if (pnl > 0) desk.consecutiveLosses = 0;
    if (desk.consecutiveLosses >= desk.config.maxConsecutiveLosses) {
      desk.botOn = false;
      pushLog(desk, "risk", "Bot paused — loss streak cap");
    }
    if (desk.sessionPnl <= -desk.config.dailyLossLimit) {
      desk.botOn = false;
      pushLog(desk, "risk", "Bot paused — daily loss limit");
    }
  }
  if (pnl == null) desk.tradesToday += 1; // entries only: a round trip is one trade
  desk.history = [trade, ...desk.history].slice(0, MAX_HISTORY);
  desk.equity = [...desk.equity, { t: trade.t, v: equity(desk) }].slice(-MAX_EQUITY);
}

function utcDay(t = nowMs()): string {
  return new Date(t).toISOString().slice(0, 10);
}

/** Daily limits are daily: a new UTC day clears the trade count, the day's P&L and the loss streak. */
function rollDay(desk: Desk): void {
  const today = utcDay();
  if (desk.day === today) return;
  if (desk.day) {
    desk.tradesToday = 0;
    desk.sessionPnl = 0;
    desk.consecutiveLosses = 0;
    pushLog(desk, "info", `New day ${today} — daily counters reset`);
  }
  desk.day = today;
}

function riskHalt(desk: Desk): string | null {
  if (desk.tradesToday >= desk.config.maxTrades) return "Max trades for this session";
  if (desk.consecutiveLosses >= desk.config.maxConsecutiveLosses) return "Loss streak cap";
  if (desk.sessionPnl <= -desk.config.dailyLossLimit) return "Daily loss limit";
  return null;
}

function executeSpot(desk: Desk, side: Side, source: Trade["source"], reason?: string): Desk {
  const halt = riskHalt(desk);
  if (halt) {
    pushLog(desk, "risk", halt);
    if (source === "bot") desk.botOn = false;
    return desk;
  }
  const price = desk.lastPrice;
  if (price <= 0) return desk;
  if (side === "buy") {
    const notional = Math.min(desk.config.notional, desk.cash);
    if (notional < 5) {
      pushLog(desk, "risk", "Not enough USDT to buy");
      return desk;
    }
    const fee = notional * SPOT_FEE;
    const qty = (notional - fee) / price;
    const newQty = desk.baseQty + qty;
    desk.avgCost = newQty > 0 ? (desk.avgCost * desk.baseQty + price * qty) / newQty : 0;
    desk.cash -= notional;
    desk.baseQty = newQty;
    const pct = Math.max(desk.config.stopLossPct ?? 0.015, 0.007);
    desk.trailStop = price * (1 - pct);
    desk.spotSeenHi = price;
    desk.spotSeenLo = price;
    const trade: Trade = {
      id: uid("tr"),
      venue: "spot",
      symbol: desk.symbol,
      side: "buy",
      action: "buy",
      qty,
      price,
      fee,
      notional,
      source,
      reason,
      t: nowMs(),
    };
    record(desk, trade);
    pushLog(desk, "trade", `${source === "bot" ? "Bot" : "Manual"} BUY ${qty.toFixed(6)} ${desk.symbol} @ ${price}`);
    return desk;
  }
  const want = desk.config.notional / price;
  const qty = Math.min(want, desk.baseQty);
  if (qty <= 0) {
    pushLog(desk, "risk", "No inventory to sell");
    return desk;
  }
  const gross = qty * price;
  const fee = gross * SPOT_FEE;
  const pnl = (price - desk.avgCost) * qty - fee;
  desk.cash += gross - fee;
  desk.baseQty -= qty;
  if (desk.baseQty <= 1e-12) {
    desk.baseQty = 0;
    desk.avgCost = 0;
  }
  const trade: Trade = {
    id: uid("tr"),
    venue: "spot",
    symbol: desk.symbol,
    side: "sell",
    action: "sell",
    qty,
    price,
    fee,
    notional: gross,
    pnl,
    source,
    reason,
    t: nowMs(),
  };
  record(desk, trade, pnl);
  pushLog(
    desk,
    "settle",
    `${source === "bot" ? "Bot" : "Manual"} SELL ${qty.toFixed(6)} ${desk.symbol} · ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} USDT`,
  );
  return desk;
}

function closeLinear(
  desk: Desk,
  source: Trade["source"],
  reason: string,
  action: Trade["action"] = "close",
  fill?: number,
): void {
  const pos = desk.position;
  if (!pos) return;
  const price = fill ?? desk.lastPrice;
  const raw =
    pos.side === "buy" ? (price - pos.entry) * pos.qty : (pos.entry - price) * pos.qty;
  const fee = pos.qty * price * LINEAR_FEE;
  const entryFee = pos.entryFee ?? 0;
  // the entry fee was already taken from cash at open; the trade result must still include it
  const pnl = raw - fee - entryFee;
  desk.cash += pos.margin + raw - fee;
  const trade: Trade = {
    id: uid("tr"),
    venue: "linear",
    symbol: desk.symbol,
    side: pos.side === "buy" ? "sell" : "buy",
    action,
    qty: pos.qty,
    price,
    fee: fee + entryFee,
    notional: pos.qty * price,
    pnl,
    source,
    reason,
    t: nowMs(),
  };
  desk.position = null;
  record(desk, trade, pnl);
  desk.lastSignalAt = nowMs();
  const tag = action === "liq" ? "LIQ" : action === "stop" ? "Stop" : action === "tp" ? "TP" : "Close";
  pushLog(
    desk,
    action === "liq" || action === "stop" ? "risk" : "settle",
    `${tag} ${pos.side.toUpperCase()} ${desk.symbol} · ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} USDT`,
  );
}

function executeLinear(desk: Desk, side: Side, source: Trade["source"], reason?: string): Desk {
  const halt = riskHalt(desk);
  if (halt) {
    pushLog(desk, "risk", halt);
    if (source === "bot") desk.botOn = false;
    return desk;
  }
  const price = desk.lastPrice;
  if (price <= 0) return desk;
  const pos = desk.position;
  if (pos) {
    if (pos.side === side) {
      pushLog(desk, "info", "Already in this position");
      return desk;
    }
    closeLinear(desk, source, reason ?? "reverse");
    return desk;
  }
  const { stop, take, dist } = brackets(desk, side, price);
  const notional = sizeNotional(desk, price, dist);
  const lev = Math.max(1, desk.config.leverage);
  const margin = notional / lev;
  const fee = notional * LINEAR_FEE;
  if (desk.cash < margin + fee) {
    pushLog(desk, "risk", "Not enough margin");
    return desk;
  }
  const qty = notional / price;
  desk.cash -= margin + fee;
  desk.position = {
    side, qty, entry: price, margin, stop, take, risk: dist, openedAt: nowMs(),
    entryFee: fee, seenHi: price, seenLo: price,
  };
  const trade: Trade = {
    id: uid("tr"),
    venue: "linear",
    symbol: desk.symbol,
    side,
    action: "open",
    qty,
    price,
    fee,
    notional,
    source,
    reason,
    t: nowMs(),
  };
  record(desk, trade);
  pushLog(
    desk,
    "trade",
    `${source === "bot" ? "Bot" : "Manual"} ${side === "buy" ? "LONG" : "SHORT"} ${qty.toFixed(6)} ${desk.symbol} · ${lev}x @ ${fmtPx(desk.symbol, price)} · SL ${fmtPx(desk.symbol, stop)} TP ${fmtPx(desk.symbol, take)}`,
  );
  return desk;
}

export function execute(desk: Desk, side: Side, source: Trade["source"], reason?: string): Desk {
  const next = cloneDesk(desk);
  rollDay(next);
  if (next.venue === "spot") return executeSpot(next, side, source, reason);
  return executeLinear(next, side, source, reason);
}

export function closePosition(desk: Desk): Desk {
  const next = cloneDesk(desk);
  if (next.venue === "spot") {
    flattenSpot(next, "manual", "flatten");
    return next;
  }
  if (!next.position) return next;
  closeLinear(next, "manual", "flatten");
  return next;
}

function flattenSpot(
  desk: Desk,
  source: Trade["source"],
  reason: string,
  action: Trade["action"] = "sell",
  fill?: number,
): void {
  if (desk.baseQty <= 0) return;
  const price = fill ?? desk.lastPrice;
  const qty = desk.baseQty;
  const gross = qty * price;
  const fee = gross * SPOT_FEE;
  const pnl = (price - desk.avgCost) * qty - fee;
  desk.cash += gross - fee;
  desk.baseQty = 0;
  desk.avgCost = 0;
  desk.trailStop = undefined;
  desk.spotSeenHi = undefined;
  desk.spotSeenLo = undefined;
  const trade: Trade = {
    id: uid("tr"),
    venue: "spot",
    symbol: desk.symbol,
    side: "sell",
    action,
    qty,
    price,
    fee,
    notional: gross,
    pnl,
    source,
    reason,
    t: nowMs(),
  };
  record(desk, trade, pnl);
  desk.lastSignalAt = nowMs() + Math.max(desk.config.cooldownSec ?? 40, 12) * 1000;
  const tag = action === "stop" ? "Stop" : action === "tp" ? "TP" : "Flatten";
  pushLog(desk, action === "stop" ? "risk" : "settle", `${tag} ${desk.symbol} · ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} USDT`);
}

export function cloneDesk(desk: Desk): Desk {
  return {
    ...desk,
    config: { ...desk.config },
    position: desk.position ? { ...desk.position } : null,
    candles: desk.candles,
    history: desk.history,
    logs: desk.logs,
    equity: desk.equity,
  };
}

export function ingestTape(desk: Desk, tape: Tape): Desk {
  const next = cloneDesk(desk);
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
    pushLog(next, "info", `${tag} · ${next.venue === "spot" ? "spot" : "USDT-M perp"} ${next.symbol}`);
  }
  return maybeStops(rescaleOpenBracket(next));
}

export function applyPrice(desk: Desk, price: number, now: number): Desk {
  const next = cloneDesk(desk);
  next.lastPrice = price;
  const forming = next.forming ?? openCandle(now, price);
  next.forming = applyTick(forming, price);
  return maybeStops(next);
}

/**
 * Remember the price extremes since the stop was set. The forming candle's high/low cannot be used:
 * it also holds prices from BEFORE the entry or before the stop moved to breakeven, which used to
 * close trades instantly at a level the market had touched earlier.
 */
function trackSeen(desk: Desk): void {
  const px = desk.lastPrice;
  if (px <= 0) return;
  const pos = desk.position;
  if (pos) {
    desk.position = {
      ...pos,
      seenHi: Math.max(pos.seenHi ?? px, px),
      seenLo: Math.min(pos.seenLo ?? px, px),
    };
  }
  if (desk.venue === "spot" && desk.baseQty > 0) {
    desk.spotSeenHi = Math.max(desk.spotSeenHi ?? px, px);
    desk.spotSeenLo = Math.min(desk.spotSeenLo ?? px, px);
  }
}

function stopHit(desk: Desk, sl: number): boolean {
  const px = desk.lastPrice;
  if (desk.venue === "spot") return desk.baseQty > 0 && Math.min(desk.spotSeenLo ?? px, px) <= sl;
  const pos = desk.position;
  if (!pos) return false;
  return pos.side === "buy" ? Math.min(pos.seenLo ?? px, px) <= sl : Math.max(pos.seenHi ?? px, px) >= sl;
}

function maybeStopLoss(desk: Desk): Desk {
  const sl = stopPrice(desk);
  if (sl == null || !stopHit(desk, sl)) return desk;
  if (desk.venue === "spot") {
    flattenSpot(desk, "bot", "stop-loss", "stop", sl);
    return desk;
  }
  closeLinear(desk, "bot", "stop-loss", "stop", sl);
  return desk;
}

function takeHit(desk: Desk, tp: number): boolean {
  const pos = desk.position;
  if (!pos) return false;
  const px = desk.lastPrice;
  return pos.side === "buy" ? Math.max(pos.seenHi ?? px, px) >= tp : Math.min(pos.seenLo ?? px, px) <= tp;
}

function maybeTakeProfit(desk: Desk): Desk {
  if (desk.venue !== "linear" || !desk.position) return desk;
  const tp = takePrice(desk);
  if (tp == null || !takeHit(desk, tp)) return desk;
  closeLinear(desk, "bot", "take-profit", "tp", tp);
  return desk;
}

function trailSpot(desk: Desk, closed: { c: number }): Desk {
  if (desk.baseQty <= 0 || desk.avgCost <= 0) return desk;
  const pct = Math.max(desk.config.stopLossPct ?? 0.015, 0.007);
  const risk = desk.avgCost * pct;
  if (risk <= 0 || (closed.c - desk.avgCost) / risk < 0.8) return desk;
  const be = desk.avgCost * (1 + SPOT_FEE * 2.4);
  if (!desk.trailStop || desk.trailStop < be) {
    desk.trailStop = be;
    desk.spotSeenHi = desk.lastPrice;
    desk.spotSeenLo = desk.lastPrice;
    pushLog(desk, "info", "Spot stop locked at breakeven + fees (closed bar)");
  }
  return desk;
}

function maybeTrailOnClose(desk: Desk, closed: { c: number }): Desk {
  if (desk.venue === "spot") return trailSpot(desk, closed);
  const pos = desk.position;
  if (desk.venue !== "linear" || !pos?.stop || !pos.qty) return desk;
  const risk = pos.risk && pos.risk > 0 ? pos.risk : Math.abs(pos.entry - pos.stop);
  if (risk <= 0) return desk;
  const move = pos.side === "buy" ? closed.c - pos.entry : pos.entry - closed.c;
  const r = move / risk;
  if (r < 0.8) return desk;
  const buf = pos.entry * LINEAR_FEE * 2.4;
  const be = pos.side === "buy" ? pos.entry + buf : pos.entry - buf;
  const fresh = { seenHi: desk.lastPrice, seenLo: desk.lastPrice };
  if (pos.side === "buy" && pos.stop < be) {
    desk.position = { ...pos, stop: be, ...fresh };
    pushLog(desk, "info", "Stop locked at breakeven + fees (closed bar)");
  } else if (pos.side === "sell" && pos.stop > be) {
    desk.position = { ...pos, stop: be, ...fresh };
    pushLog(desk, "info", "Stop locked at breakeven + fees (closed bar)");
  }
  return desk;
}

function maybeSpotTake(desk: Desk): Desk {
  if (desk.venue !== "spot" || desk.baseQty <= 0 || desk.avgCost <= 0) return desk;
  const pct = Math.max(desk.config.stopLossPct ?? 0.015, 0.007);
  const dist = desk.avgCost * pct;
  const r = Math.max(1.5, desk.config.takeProfitR ?? 1.5);
  const tp = desk.avgCost + dist * r;
  const hi = desk.forming ? Math.max(desk.forming.h, desk.lastPrice) : desk.lastPrice;
  if (hi < tp) return desk;
  flattenSpot(desk, "bot", "take-profit", "tp", tp);
  return desk;
}

function maybeMaxHold(desk: Desk): Desk {
  const pos = desk.position;
  if (desk.venue !== "linear" || !pos) return desk;
  if (!pos.openedAt) {
    desk.position = { ...pos, openedAt: nowMs() };
    return desk;
  }
  const holdMin = desk.config.maxHoldMin ?? 5;
  if (holdMin <= 0 || nowMs() - pos.openedAt < holdMin * 60 * 1000) return desk;
  closeLinear(desk, "bot", `max hold ${holdMin}m`, "close");
  return desk;
}

function maybeBreakeven(desk: Desk): Desk {
  const pos = desk.position;
  if (desk.venue !== "linear" || !pos) return desk;
  const move = pos.side === "buy" ? desk.lastPrice - pos.entry : pos.entry - desk.lastPrice;
  const need = pos.risk && pos.risk > 0 ? pos.risk : pos.entry * 0.0022;
  if (move < need) return desk;
  // breakeven must cover BOTH fees (entry + exit), not just one
  const f = LINEAR_FEE;
  const be = pos.side === "buy" ? (pos.entry * (1 + f)) / (1 - f) : (pos.entry * (1 - f)) / (1 + f);
  const fresh = { seenHi: desk.lastPrice, seenLo: desk.lastPrice };
  if (pos.side === "buy" && (pos.stop == null || pos.stop < be)) {
    desk.position = { ...pos, stop: be, ...fresh };
    pushLog(desk, "info", "Stop moved to breakeven after 1R");
  } else if (pos.side === "sell" && (pos.stop == null || pos.stop > be)) {
    desk.position = { ...pos, stop: be, ...fresh };
    pushLog(desk, "info", "Stop moved to breakeven after 1R");
  }
  return desk;
}

function maybeStops(desk: Desk): Desk {
  trackSeen(desk);
  return maybeLiquidate(maybeTakeProfit(maybeSpotTake(maybeStopLoss(maybeBreakeven(maybeMaxHold(desk))))));
}

function maybeLiquidate(desk: Desk): Desk {
  if (desk.venue !== "linear" || !desk.position) return desk;
  const liq = liqPrice(desk);
  if (liq == null) return desk;
  const pos = desk.position;
  const hit = pos.side === "buy" ? desk.lastPrice <= liq : desk.lastPrice >= liq;
  if (!hit) return desk;
  closeLinear(desk, "bot", "liquidation", "liq");
  desk.botOn = false;
  return desk;
}

function say(desk: Desk, text: string): void {
  setBotNote(text);
  if (desk.logs[0]?.text !== text) pushLog(desk, "info", text);
}

function tapeNote(desk: Desk, extra: string): string {
  const px = closes(desk.candles);
  const r = rsi(px, 14);
  const e = lastEma(px, 50);
  const lastPx = px[px.length - 1];
  const bias = e != null && lastPx != null && lastPx > e ? "uptrend" : "downtrend";
  const rsiTxt = r == null ? "RSI warming up" : `RSI ${r.toFixed(1)}`;
  return `${extra} · ${rsiTxt} · ${bias}`;
}

export function onNewBar(desk: Desk, closed: { t: number; c?: number }): Desk {
  let next = cloneDesk(desk);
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
  const held =
    next.venue === "spot" && next.baseQty > 0
      ? { side: "buy" as const, qty: next.baseQty, entry: next.avgCost, margin: next.baseQty * next.avgCost }
      : next.position;
  const signal = evaluate(next.config.strategy, next.candles, {
    venue: next.venue,
    position: held,
    losses: next.consecutiveLosses,
  });
  if (!signal || signal.strength < next.config.minStrength) {
    say(next, tapeNote(next, next.config.strategy === "trend_rsi" ? trendWait(next.candles) : "With the trend only"));
    return next;
  }
  const trendN = next.config.trendEma ?? 0;
  if (!signal.exit && trendN > 0) {
    const ema = lastEma(closes(next.candles), trendN);
    const px = next.candles[next.candles.length - 1]?.c ?? 0;
    if (ema != null && ((signal.side === "buy" && px < ema) || (signal.side === "sell" && px > ema))) {
      say(next, tapeNote(next, `Against the EMA${trendN} trend — skipped`));
      return next;
    }
  }
  if (!signal.exit && nowMs() - next.lastSignalAt < next.config.cooldownSec * 1000) {
    say(next, tapeNote(next, "Cooldown"));
    return next;
  }
  next.lastSignalAt = nowMs();
  setBotNote(signal.reason ?? "Entering");
  pushLog(next, "signal", `${signal.side.toUpperCase()} · ${signal.reason}`);
  return execute(next, signal.side, "bot", signal.reason);
}

export function scanBar(desk: Desk, force = false): Desk {
  if (!desk.botOn) return desk;
  const last = desk.candles[desk.candles.length - 1];
  if (!last) {
    const next = cloneDesk(desk);
    pushLog(next, "info", "Autopilot on — waiting for market tape.");
    return next;
  }
  const next = cloneDesk(desk);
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
    pushLog(scanned, "info", `No setup — ${rsiTxt} · ${bias}. Next 1m close is taken automatically.`);
  }
  return scanned;
}

export function armDesk(desk: Desk): Desk {
  const next = cloneDesk(desk);
  next.botOn = true;
  rollDay(next);
  if (next.consecutiveLosses >= next.config.maxConsecutiveLosses) {
    // switching the bot back on is the owner's decision; without this it turned itself off again at once
    next.consecutiveLosses = 0;
    pushLog(next, "risk", "Loss streak cleared by turning Autopilot on");
  }
  pushLog(next, "info", "Autopilot on — bot enters by itself. Scanning last close.");
  return scanBar(next, true);
}

export function tickSim(desk: Desk, dtMs: number): Desk {
  if (desk.feed !== "sim" || dtMs <= 0 || desk.lastPrice <= 0) return desk;
  const m = getMarket(desk.symbol);
  const rng = Math.random;
  let price = desk.lastPrice;
  const steps = Math.min(4, Math.max(1, Math.round(dtMs / 80)));
  for (let i = 0; i < steps; i++) price = stepPrice(m.vol, price, price, rng);
  const next = applyPrice(desk, price, nowMs());
  const tfMs = intervalMs(next.interval);
  const forming = next.forming;
  if (forming && nowMs() - forming.t >= tfMs) {
    const closed = { ...forming, c: next.lastPrice };
    next.candles = uniqueCandles([...next.candles, closed]).slice(-MAX_CANDLES);
    next.forming = openCandle(nowMs(), next.lastPrice);
    return onNewBar(next, closed);
  }
  return next;
}

export function patchConfig(desk: Desk, patch: Partial<BotConfig>): Desk {
  return { ...desk, config: { ...desk.config, ...patch } };
}

export function tenSecondTestDesk(symbol = "BTCUSDT"): Desk {
  const next = emptyDesk("linear");
  next.symbol = symbol;
  next.interval = "10s";
  next.config = {
    ...DEFAULT_LINEAR,
    cooldownSec: 25,
    maxTrades: 24,
    maxConsecutiveLosses: 2,
    dailyLossLimit: 250,
    stopLossPct: 0.015,
    takeProfitR: 1.5,
    minStrength: 0.65,
    riskPct: 0.007,
  };
  pushLog(next, "info", "10s test tape only. Working bots use 1-minute Bybit candles.");
  return next;
}

export function resetDesk(desk: Desk): Desk {
  const keep = { venue: desk.venue, symbol: desk.symbol, interval: desk.interval, config: desk.config, feed: desk.feed };
  const next = emptyDesk(desk.venue);
  return {
    ...next,
    ...keep,
    config: { ...desk.config },
    logs: [
      {
        id: uid("log"),
        t: nowMs(),
        kind: "info",
        text: `Reset ${desk.venue} desk · ${START_CASH.toLocaleString()} USDT`,
      },
    ],
  };
}
