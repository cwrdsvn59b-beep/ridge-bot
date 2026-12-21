// Ridge bot server: runs the desk 24/7, copies fills to Bybit, serves a small JSON API to the panel.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import {
  armDesk, closePosition, emptyDesk, equity, execute, ingestTape, onNewBar, patchConfig, resetDesk, stopPrice, takePrice, upnl,
} from "../engine/engine";
import { LEVERAGE, MARKETS, MARKET_MAP, MEME, STOP_LOSS } from "../engine/markets";
import { STRATEGY_META, strategiesFor } from "../engine/strategies";
import type { BotConfig, Desk, Side, Tape } from "../engine/types";
import { instrument, klines, type Net } from "./bybit";
import { checkKeys, freshMirror, LIVE_MIN_TRADES, mirrorFills, unlocked, type MirrorState } from "./mirror";

export const VERSION = "1.0.0";
const DATA = process.env.RIDGE_DATA || join(dirname(process.argv[1] || "."), "..", "data");
const PORT = Number(process.env.RIDGE_PORT || 8091);
const HOST = process.env.RIDGE_HOST || "127.0.0.1"; // only the panel on this machine talks to it
const POLL_MS = 3000;
const DESK_FILE = join(DATA, "desk.json");
const MIRROR_FILE = join(DATA, "mirror.json");

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}
function writeJson(file: string, obj: unknown, mode = 0o600): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj), { mode });
  renameSync(tmp, file);
}

function loadDesk(): Desk {
  const saved = readJson<Partial<Desk> | null>(DESK_FILE, null);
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
    config: { ...base.config, ...(saved.config ?? {}) },
    history: saved.history ?? [],
    logs: saved.logs ?? [],
    equity: saved.equity?.length ? saved.equity : base.equity,
  };
}

let desk = loadDesk();
const mirror: MirrorState = { ...freshMirror(), ...readJson<Partial<MirrorState>>(MIRROR_FILE, {}) };
// Fills made before this start were already handled (or the server was off): never re-send them.
mirror.seen = [...new Set([...mirror.seen, ...desk.history.map((t) => t.id)])].slice(-400);
let lastOk = 0;
let lastErr = "";
let dirty = true;

function log(text: string): void {
  desk = { ...desk, logs: [{ id: `log-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, t: Date.now(), kind: "info" as const, text }, ...desk.logs].slice(0, 120) };
  dirty = true;
  console.log(new Date().toISOString(), text);
}

function save(): void {
  if (!dirty) return;
  const { candles: _c, forming: _f, ...rest } = desk;
  writeJson(DESK_FILE, { ...rest, history: desk.history.slice(0, 300), equity: desk.equity.slice(-300) });
  writeJson(MIRROR_FILE, mirror);
  dirty = false;
}

let mirrorBusy = false;
async function afterChange(): Promise<void> {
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

/** Same as the app's store: take the tape, and on a freshly closed candle let the bot decide. */
function withTape(d: Desk, tape: Tape): Desk {
  const prevT = d.lastBarT;
  let next = ingestTape(d, tape);
  const last = next.candles[next.candles.length - 1];
  if (last && last.t > prevT && prevT > 0) return onNewBar(next, last);
  if (last) next = { ...next, lastBarT: last.t };
  return next;
}

export async function poll(): Promise<void> {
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

// ------------------------------------------------------------------ report
function report(d: Desk) {
  const closed = d.history.filter((t) => t.pnl != null);
  const wins = closed.filter((t) => (t.pnl ?? 0) > 0);
  const losses = closed.filter((t) => (t.pnl ?? 0) <= 0);
  const sum = (xs: typeof closed) => xs.reduce((s, t) => s + (t.pnl ?? 0), 0);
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
    fees: d.history.reduce((s, t) => s + (t.action === "open" ? 0 : t.fee), 0),
  };
}

function view() {
  const d = desk;
  const keyInfo = (n: Net) => {
    const k = mirror.keys[n];
    return { has: Boolean(k?.apiKey), hint: k?.apiKey ? `…${k.apiKey.slice(-4)}` : "" };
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
      stops: STOP_LOSS,
    },
    mirror: {
      mode: mirror.mode,
      balanceCap: mirror.balanceCap,
      keys: { demo: keyInfo("demo"), live: keyInfo("live") },
      msg: mirror.msg,
      halted: mirror.halted,
      lastEquity: mirror.lastEquity,
      demo: { ...mirror.demo, need: LIVE_MIN_TRADES },
      unlocked: unlocked(mirror),
    },
  };
}

// ------------------------------------------------------------------ settings validation
const LIMITS: Record<string, [number, number]> = {
  notional: [10, 1_000_000], leverage: [1, 20], stopLossPct: [0, 0.05], takeProfitR: [0.5, 5], riskPct: [0.002, 0.03],
  minStrength: [0, 1], cooldownSec: [0, 3600], maxTrades: [1, 500], maxConsecutiveLosses: [1, 50], dailyLossLimit: [1, 1_000_000],
  stopMinPct: [0.001, 0.05], stopMaxPct: [0.001, 0.05], minTargetPct: [0.001, 0.1], maxHoldMin: [0, 1440], trendEma: [0, 300],
};
export const RECOMMENDED: Partial<BotConfig> = {
  strategy: "majority", stopLossPct: 0, takeProfitR: 1.5, cooldownSec: 300, minStrength: 0.62,
  stopMinPct: 0.008, stopMaxPct: 0.012, minTargetPct: 0.015, maxHoldMin: 120, trendEma: 200,
};
function validConfig(x: Record<string, unknown>): Partial<BotConfig> | string {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(x)) {
    if (k === "strategy") {
      if (!(String(v) in STRATEGY_META)) return "неизвестная стратегия";
      out.strategy = String(v);
      continue;
    }
    const lim = LIMITS[k];
    if (!lim) continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < lim[0] || n > lim[1]) return `${k}: допустимо ${lim[0]}…${lim[1]}`;
    out[k] = n;
  }
  return out as Partial<BotConfig>;
}

// ------------------------------------------------------------------ http
function send(res: ServerResponse, code: number, obj: unknown): void {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
}
function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let d = "";
    req.on("data", (c) => {
      d += c;
      if (d.length > 1e5) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(d ? (JSON.parse(d) as Record<string, unknown>) : {});
      } catch {
        reject(new Error("не JSON"));
      }
    });
    req.on("error", reject);
  });
}

export async function handle(method: string, path: string, body: Record<string, unknown>): Promise<[number, unknown]> {
  if (method === "GET" && path === "/state") return [200, view()];
  if (method !== "POST") return [404, { error: "нет такого адреса" }];
  switch (path) {
    case "/config": {
      const v = validConfig({ ...(body.recommended ? RECOMMENDED : {}), ...((body.patch as Record<string, unknown>) ?? {}) });
      if (typeof v === "string") return [400, { error: v }];
      desk = patchConfig(desk, v);
      log(`Настройки изменены: ${Object.entries(v).map(([k, x]) => `${k}=${x}`).join(", ")}`);
      return [200, view()];
    }
    case "/bot": {
      if (body.on) desk = armDesk(desk);
      else {
        desk = { ...desk, botOn: false };
        log("Автопилот выключен");
      }
      await afterChange();
      return [200, view()];
    }
    case "/manual": {
      const side = body.side === "buy" || body.side === "sell" ? (body.side as Side) : null;
      if (!side) return [400, { error: "side: buy или sell" }];
      desk = execute(desk, side, "manual", "ручная сделка из панели");
      await afterChange();
      return [200, view()];
    }
    case "/flatten": {
      desk = closePosition(desk);
      await afterChange();
      return [200, view()];
    }
    case "/reset": {
      if (desk.position) return [400, { error: "сначала закрой позицию" }];
      desk = { ...resetDesk(desk), feed: "bybit" };
      dirty = true;
      return [200, view()];
    }
    case "/symbol": {
      const symbol = String(body.symbol ?? "");
      if (!MARKET_MAP.has(symbol)) return [400, { error: "этой пары нет в списке" }];
      if (symbol === desk.symbol) return [200, view()];
      if (desk.position) return [400, { error: "сначала закрой позицию — пара меняется только без открытой сделки" }];
      try {
        await instrument(symbol); // the pair must exist on Bybit
      } catch (e) {
        return [400, { error: `Bybit не знает пару ${symbol}: ${e instanceof Error ? e.message : e}` }];
      }
      const prev = desk.symbol;
      desk = { ...desk, symbol, candles: [], forming: null, lastPrice: 0, lastBarT: 0 };
      log(`Пара изменена: ${prev} → ${symbol}. Бот начнёт с новых свечей.`);
      await poll();
      return [200, view()];
    }
    case "/mirror":
      return mirrorRoute(body);
  }
  return [404, { error: "нет такого адреса" }];
}

async function mirrorRoute(b: Record<string, unknown>): Promise<[number, unknown]> {
  const net: Net = b.net === "live" || b.mode === "live" ? "live" : "demo";
  if (typeof b.balanceCap === "number" || typeof b.balanceCap === "string") {
    const cap = Number(b.balanceCap);
    if (!Number.isFinite(cap) || cap < 0) return [400, { error: "лимит баланса: число ≥ 0" }];
    mirror.balanceCap = cap;
  }
  if (b.clearHalt) mirror.halted = "";
  const keys = { ...(mirror.keys[net] ?? { apiKey: "", apiSecret: "" }) };
  if (typeof b.apiKey === "string" && b.apiKey.trim()) keys.apiKey = b.apiKey.trim();
  if (typeof b.apiSecret === "string" && b.apiSecret.trim()) keys.apiSecret = b.apiSecret.trim();
  if (b.mode === "off") {
    mirror.mode = "off";
    log("Отправка на Bybit выключена, бот торгует только на бумаге");
    dirty = true;
    return [200, view()];
  }
  if (b.mode === "live" && !unlocked(mirror)) {
    return [400, { error: `основной счёт откроется после ${LIVE_MIN_TRADES} сделок на демо с итогом в плюс (сейчас ${mirror.demo.trades}, итог ${mirror.demo.pnl.toFixed(2)})`, state: view() }];
  }
  if (b.check || b.mode === "demo" || b.mode === "live") {
    if (!keys.apiKey || !keys.apiSecret) return [400, { error: "введи API Key и Secret" }];
    let chk;
    try {
      chk = await checkKeys(net, keys, desk.symbol);
    } catch (e) {
      return [400, { error: `проверка ключей не прошла: ${e instanceof Error ? e.message : e}` }];
    }
    mirror.keys[net] = keys;
    mirror.lastEquity = chk.equity;
    dirty = true;
    if (b.mode === "demo" || b.mode === "live") {
      if (chk.problems.length) return [400, { error: `сначала поправь на Bybit: ${chk.problems.join("; ")}`, check: chk, state: view() }];
      if (desk.position) return [400, { error: "у бота открыта позиция — включи отправку, когда она закроется", check: chk, state: view() }];
      mirror.mode = b.mode;
      mirror.halted = "";
      log(`Сделки бота теперь отправляются на ${b.mode === "live" ? "ОСНОВНОЙ счёт Bybit (реальные деньги)" : "демо-счёт Bybit"}`);
    }
    return [200, { ...view(), check: chk }];
  }
  if (keys.apiKey && keys.apiSecret) mirror.keys[net] = keys;
  dirty = true;
  return [200, view()];
}

export function start(): void {
  mkdirSync(DATA, { recursive: true });
  createServer(async (req, res) => {
    try {
      const body = req.method === "POST" ? await readBody(req) : {};
      const [code, obj] = await handle(req.method || "GET", (req.url || "/").split("?")[0]!, body);
      send(res, code, obj);
      save();
    } catch (e) {
      send(res, 500, { error: e instanceof Error ? e.message : String(e) });
    }
  }).listen(PORT, HOST, () => console.log(`Ridge ${VERSION} on ${HOST}:${PORT}, data ${DATA}`));
  const loop = async () => {
    await poll();
    save();
    setTimeout(loop, POLL_MS);
  };
  void loop();
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      dirty = true;
      save();
      process.exit(0);
    });
  }
}

if (process.env.RIDGE_NO_START !== "1") start();
