// Copies the bot's fills to Bybit (demo or main account), sized from the REAL Bybit balance.
import { equity } from "../engine/engine";
import type { Desk, Trade } from "../engine/types";
import { floorStep, instrument, roundTick, signed, type Instrument, type Keys, type Net } from "./bybit";

export const LIVE_MIN_TRADES = 20;

export type MirrorState = {
  mode: "off" | Net;
  /** Most USDT of the Bybit balance the bot may size from; 0 = the whole balance. */
  balanceCap: number;
  keys: Partial<Record<Net, Keys>>;
  /** Fill ids already handled (sent, skipped or made before the server started). */
  seen: string[];
  demo: { trades: number; pnl: number };
  halted: string;
  msg: string;
  lastEquity: number;
  /** Real qty / paper qty of the open position, to scale the paper result for the report. */
  ratio: number;
};

export function freshMirror(): MirrorState {
  return { mode: "off", balanceCap: 0, keys: {}, seen: [], demo: { trades: 0, pnl: 0 }, halted: "", msg: "", lastEquity: 0, ratio: 0 };
}

export const unlocked = (m: MirrorState) => m.demo.trades >= LIVE_MIN_TRADES && m.demo.pnl > 0;

type Log = (text: string) => void;
const instCache = new Map<string, Instrument>();

async function inst(symbol: string): Promise<Instrument> {
  let i = instCache.get(symbol);
  if (!i) {
    i = await instrument(symbol);
    instCache.set(symbol, i);
  }
  return i;
}

export async function walletEquity(net: Net, keys: Keys): Promise<{ equity: number; available: number }> {
  const r = await signed<{ list?: { totalEquity?: string; totalAvailableBalance?: string }[] }>(
    net, keys, "GET", "/v5/account/wallet-balance", { accountType: "UNIFIED" });
  if (r.retCode !== 0) throw new Error(r.retMsg || "баланс не прочитан");
  const row = r.result?.list?.[0] ?? {};
  return { equity: Number(row.totalEquity ?? 0), available: Number(row.totalAvailableBalance ?? 0) };
}

export async function bybitPosition(net: Net, keys: Keys, symbol: string): Promise<{ side: "buy" | "sell" | null; size: number }> {
  const r = await signed<{ list?: { side?: string; size?: string }[] }>(net, keys, "GET", "/v5/position/list", { category: "linear", symbol });
  if (r.retCode !== 0) throw new Error(r.retMsg || "позиция не прочитана");
  const row = (r.result?.list ?? []).find((p) => Number(p.size) > 0);
  if (!row) return { side: null, size: 0 };
  return { side: String(row.side).toLowerCase() === "buy" ? "buy" : "sell", size: Number(row.size) };
}

/** Key check for the panel: balance, margin mode, position mode. */
export async function checkKeys(net: Net, keys: Keys, symbol: string): Promise<{ equity: number; problems: string[] }> {
  const problems: string[] = [];
  const w = await walletEquity(net, keys);
  if (!(w.equity > 0)) problems.push(`на ${net === "live" ? "основном" : "демо"}-счёте нет средств`);
  const pos = await signed<{ list?: { positionIdx?: number | string }[] }>(net, keys, "GET", "/v5/position/list", { category: "linear", symbol });
  if (pos.retCode !== 0) problems.push("нет доступа к позициям: " + pos.retMsg);
  else if ((pos.result?.list ?? []).some((p) => Number(p.positionIdx) > 0)) problems.push("включён режим Hedge — нужен One-Way (односторонний)");
  if (net === "live") {
    const q = await signed<{ ips?: string[]; permissions?: { Wallet?: string[] } }>(net, keys, "GET", "/v5/user/query-api", {});
    if (q.retCode === 0) {
      if ((q.result?.permissions?.Wallet ?? []).some((p) => /withdraw/i.test(p))) problems.push("у ключа включён вывод средств — создай ключ без вывода");
      const ips = q.result?.ips ?? [];
      if (!ips.length || ips.includes("*")) problems.push("ключ не привязан к IP сервера");
    }
  }
  return { equity: w.equity, problems };
}

/**
 * Send new fills, oldest first. Entries are sized from the Bybit balance:
 * real qty = paper qty × (Bybit balance, capped) / paper equity — same risk share as the bot.
 */
export async function mirrorFills(desk: Desk, m: MirrorState, log: Log): Promise<void> {
  const seen = new Set(m.seen);
  const fresh = desk.history.filter((t) => !seen.has(t.id)).reverse();
  if (!fresh.length) return;
  for (const t of fresh) {
    seen.add(t.id);
    m.seen = [...seen].slice(-400);
    if (m.mode === "off") continue;
    const keys = m.keys[m.mode];
    if (!keys) {
      m.msg = "ключей нет — сделка осталась только в боте";
      continue;
    }
    if (m.halted && t.action === "open") {
      m.msg = `ордер не отправлен: ${m.halted}`;
      continue;
    }
    try {
      await sendOne(desk, t, m, m.mode, keys, log);
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      m.halted = `ошибка Bybit: ${err}`;
      m.msg = m.halted;
      log(`Bybit: ${err}. Новые входы на бирже остановлены, закрытия продолжают отправляться.`);
    }
  }
}

async function sendOne(desk: Desk, t: Trade, m: MirrorState, net: Net, keys: Keys, log: Log): Promise<void> {
  const i = await inst(t.symbol);
  const where = net === "live" ? "ОСНОВНОЙ счёт" : "демо";
  const pos = await bybitPosition(net, keys, t.symbol);
  if (t.action === "open") {
    if (pos.side === t.side) {
      m.msg = "на Bybit уже открыта такая позиция — вход пропущен";
      return;
    }
    if (pos.side) {
      m.msg = "на Bybit открыта позиция в другую сторону — вход пропущен, закрой её вручную";
      log(m.msg);
      return;
    }
    const w = await walletEquity(net, keys);
    m.lastEquity = w.equity;
    const base = m.balanceCap > 0 ? Math.min(m.balanceCap, w.equity) : w.equity;
    const paperEq = Math.max(1, equity(desk));
    const ratio = base / paperEq;
    const qty = floorStep(t.qty * ratio, i.qtyStep);
    if (qty < i.minQty || qty * t.price < i.minNotional) {
      m.msg = `вход пропущен: от баланса ${base.toFixed(2)} USDT выходит ${qty} ${t.symbol.replace("USDT", "")}, меньше минимального лота`;
      log(m.msg);
      return;
    }
    const lev = String(Math.max(1, Math.round(desk.config.leverage)));
    const lr = await signed(net, keys, "POST", "/v5/position/set-leverage", { category: "linear", symbol: t.symbol, buyLeverage: lev, sellLeverage: lev });
    if (lr.retCode !== 0 && lr.retCode !== 110043) log(`плечо ${lev}x не выставлено: ${lr.retMsg}`);
    const o = await signed(net, keys, "POST", "/v5/order/create", {
      category: "linear", symbol: t.symbol, side: t.side === "buy" ? "Buy" : "Sell", orderType: "Market",
      qty: String(qty), positionIdx: 0,
    });
    if (o.retCode !== 0) throw new Error(`вход не принят: ${o.retMsg}`);
    m.ratio = qty / t.qty;
    const p = desk.position;
    if (p?.stop || p?.take) {
      const ts: Record<string, string | number> = { category: "linear", symbol: t.symbol, tpslMode: "Full", positionIdx: 0 };
      if (p.stop) ts.stopLoss = roundTick(p.stop, i.tickSize);
      if (p.take) ts.takeProfit = roundTick(p.take, i.tickSize);
      const s = await signed(net, keys, "POST", "/v5/position/set-trading-stop", ts);
      if (s.retCode !== 0) log(`стоп/тейк на бирже не выставлены: ${s.retMsg}`);
    }
    m.msg = `${where}: открыт ${t.side === "buy" ? "ЛОНГ" : "ШОРТ"} ${qty} по рынку (от баланса ${base.toFixed(2)} USDT)`;
    log(m.msg);
    return;
  }
  // close / stop / tp / liq: close exactly what Bybit holds, only if it is the bot's side
  if (!pos.side) {
    m.msg = "на Bybit позиции уже нет (сработал стоп/тейк биржи) — закрытие не нужно";
    countDemo(m, net, t);
    return;
  }
  if (pos.side === t.side) {
    m.msg = "на Bybit позиция в другую сторону — закрытие не отправлено";
    log(m.msg);
    return;
  }
  const o = await signed(net, keys, "POST", "/v5/order/create", {
    category: "linear", symbol: t.symbol, side: t.side === "buy" ? "Buy" : "Sell", orderType: "Market",
    qty: String(pos.size), reduceOnly: true, positionIdx: 0,
  });
  if (o.retCode !== 0) throw new Error(`закрытие не принято: ${o.retMsg}`);
  countDemo(m, net, t);
  m.msg = `${where}: позиция ${pos.size} закрыта (${t.reason ?? t.action})`;
  log(m.msg);
}

/** Only round trips that were really opened on the exchange count toward unlocking the main account. */
function countDemo(m: MirrorState, net: Net, t: Trade): void {
  const mirrored = m.ratio > 0;
  m.ratio = 0;
  if (net !== "demo" || t.pnl == null || !mirrored) return;
  m.demo.trades += 1;
  m.demo.pnl += t.pnl;
}
