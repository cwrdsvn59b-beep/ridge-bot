import { atr } from "./indicators";
import type { BotConfig, Candle, Desk, Trade } from "./types";

export function closedTrades(desk: Desk): Trade[] {
  return desk.history.filter((t) => t.pnl != null);
}

export function recentNet(desk: Desk, n = 5): number {
  return closedTrades(desk)
    .slice(0, n)
    .reduce((s, t) => s + (t.pnl ?? 0), 0);
}

export function winRate(desk: Desk, n = 8): number | null {
  const rows = closedTrades(desk).slice(0, n);
  if (rows.length < 3) return null;
  return rows.filter((t) => (t.pnl ?? 0) > 0).length / rows.length;
}

export function isChop(cs: Candle[]): boolean {
  if (cs.length < 20) return false;
  const a = atr(cs, 14);
  if (a == null || a <= 0) return true;
  const w = cs.slice(-20);
  let hi = -Infinity;
  let lo = Infinity;
  for (const c of w) {
    if (c.h > hi) hi = c.h;
    if (c.l < lo) lo = c.l;
  }
  return (hi - lo) / a < 1.4;
}

const TUNE_DEFAULTS: Partial<BotConfig> = {
  minStrength: 0.62,
  cooldownSec: 40,
  takeProfitR: 1.2,
  stopLossPct: 0.0018,
  riskPct: 0.004,
  maxConsecutiveLosses: 4,
  dailyLossLimit: 150,
};

/**
 * Fill in only missing or broken values. It used to overwrite every setting on every bar,
 * so the sliders in the Bot tab (risk, target, strength, cooldown, loss limits) did nothing.
 */
export function autoTune(desk: Desk): BotConfig {
  const c: BotConfig = { ...desk.config };
  for (const [k, v] of Object.entries(TUNE_DEFAULTS) as [keyof BotConfig, number][]) {
    const cur = c[k];
    if (typeof cur !== "number" || !Number.isFinite(cur) || cur < 0) (c as Record<string, unknown>)[k] = v;
  }
  return c;
}

export function entryGate(desk: Desk): string | null {
  if (desk.consecutiveLosses >= desk.config.maxConsecutiveLosses) {
    return "Auto-lock — loss streak. No new entries.";
  }
  if (desk.sessionPnl <= -desk.config.dailyLossLimit) {
    return "Auto-lock — daily loss limit.";
  }
  return null;
}
