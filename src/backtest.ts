// Replays real 1-minute candles through the exact Ridge engine (same entries, stops, fees).
import { setClock } from "./engine/clock";
import { emptyDesk, onNewBar, applyPrice, patchConfig, equity } from "./engine/engine";
import type { BotConfig, Candle, Desk } from "./engine/types";

export type BtResult = {
  trades: number; wins: number; net: number; fees: number; maxDD: number; pf: number; byReason: Record<string, [number, number]>;
};

export function backtest(bars: Candle[], symbol: string, cfg: Partial<BotConfig>, warmup = 200): BtResult {
  let t = bars[0]!.t;
  setClock(() => t);
  try {
    let d: Desk = { ...emptyDesk("linear"), symbol, feed: "bybit" };
    d = patchConfig(d, { maxTrades: 100000, dailyLossLimit: 1e9, maxConsecutiveLosses: 1e9, ...cfg });
    d.candles = bars.slice(0, warmup);
    d.lastBarT = bars[warmup - 1]!.t;
    let peak = equity(d), maxDD = 0;
    const seen = new Set<string>(); const all: Desk["history"] = [];
    const collect = () => { for (const x of d.history) { if (seen.has(x.id)) break; seen.add(x.id); if (x.pnl != null) all.push(x); } };
    for (let k = warmup; k < bars.length; k++) {
      const b = bars[k]!;
      const up = b.c >= b.o;
      const path: [number, number][] = [[b.o, 0], [up ? b.l : b.h, 20e3], [up ? b.h : b.l, 40e3], [b.c, 59e3]];
      d.forming = null;
      for (const [p, dt] of path) {
        t = b.t + dt;
        d = applyPrice(d, p, t);
        collect();
      }
      t = b.t + 60e3;
      d.candles = bars.slice(Math.max(0, k - 299), k + 1);
      d.forming = null;
      d.botOn = true;
      d = onNewBar(d, b);
      collect();
      const e = equity(d);
      peak = Math.max(peak, e);
      maxDD = Math.max(maxDD, peak - e);
      if (d.history.length > 400) d.history = d.history.slice(0, 400);
    }
    // count all closed trades (history is trimmed, so tally while running would be better; keep it simple)
    return summarize(d, all, maxDD);
  } finally {
    setClock(null);
  }
}

function summarize(d: Desk, closed: Desk["history"], maxDD: number): BtResult {
  const by: Record<string, [number, number]> = {};
  let gw = 0, gl = 0;
  for (const x of closed) {
    const k = (x.reason ?? x.action).replace(/max hold \d+m/, "max hold");
    by[k] = by[k] ?? [0, 0];
    by[k][0]++;
    by[k][1] = +(by[k][1] + (x.pnl ?? 0)).toFixed(2);
    if ((x.pnl ?? 0) > 0) gw += x.pnl!; else gl -= x.pnl!;
  }
  return {
    trades: closed.length, wins: closed.filter((x) => (x.pnl ?? 0) > 0).length,
    net: +(equity(d) - d.startCash).toFixed(2), fees: +closed.reduce((s, x) => s + x.fee, 0).toFixed(2),
    maxDD: +maxDD.toFixed(2), pf: gl ? +(gw / gl).toFixed(2) : 0, byReason: by,
  };
}
