import { backtest } from "../src/backtest";
async function fetchBars(symbol: string, days: number) {
  const out: { t: number; o: number; h: number; l: number; c: number }[] = [];
  let end = Date.now();
  const need = days * 1440;
  while (out.length < need) {
    const r = await (await fetch(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${symbol}&interval=1&limit=1000&end=${end}`)).json();
    const list: string[][] = r.result?.list ?? [];
    if (!list.length) break;
    for (const x of list) out.push({ t: +x[0]!, o: +x[1]!, h: +x[2]!, l: +x[3]!, c: +x[4]! });
    end = +list[list.length - 1]![0]! - 1;
  }
  const m = new Map(out.map((b) => [b.t, b]));
  return [...m.values()].sort((a, b) => a.t - b.t).filter((b) => b.t + 60000 <= Date.now());
}
(globalThis as any).RB = { backtest, fetchBars, bars: {} as Record<string, unknown> };
