import type { BotConfig, Market } from "./types";

export const MARKETS: Market[] = [
  { symbol: "BTCUSDT", base: "BTC", quote: "USDT", digits: 2, qtyDigits: 5, vol: 18 },
  { symbol: "ETHUSDT", base: "ETH", quote: "USDT", digits: 2, qtyDigits: 4, vol: 1.4 },
  { symbol: "SOLUSDT", base: "SOL", quote: "USDT", digits: 3, qtyDigits: 2, vol: 0.22 },
  { symbol: "XRPUSDT", base: "XRP", quote: "USDT", digits: 4, qtyDigits: 1, vol: 0.002 },
  { symbol: "DOGEUSDT", base: "DOGE", quote: "USDT", digits: 5, qtyDigits: 0, vol: 0.0004 },
];

export const MARKET_MAP = new Map(MARKETS.map((m) => [m.symbol, m]));

export function getMarket(symbol: string): Market {
  return MARKET_MAP.get(symbol) ?? MARKETS[0]!;
}

export const INTERVALS = [
  { id: "10s", label: "10s", sec: 10 },
  { id: "1", label: "1m", sec: 60 },
  { id: "5", label: "5m", sec: 300 },
  { id: "15", label: "15m", sec: 900 },
] as const;

export function intervalSec(id: string): number {
  return INTERVALS.find((i) => i.id === id)?.sec ?? 60;
}

export function intervalMs(id: string): number {
  return intervalSec(id) * 1000;
}

export function isTestInterval(id: string): boolean {
  return id === "10s";
}

export const SPOT_FEE = 0.001;
export const LINEAR_FEE = 0.00055;
export const START_CASH = 10_000;

const WORKING = {
  strategy: "trend_rsi" as const,
  minStrength: 0.62,
  cooldownSec: 40,
  maxTrades: 48,
  dailyLossLimit: 150,
  maxConsecutiveLosses: 4,
  stopLossPct: 0.0018,
  riskPct: 0.004,
  takeProfitR: 1.2,
};

export const DEFAULT_SPOT: BotConfig = {
  ...WORKING,
  notional: 1500,
  leverage: 1,
};

export const DEFAULT_LINEAR: BotConfig = {
  ...WORKING,
  notional: 2000,
  leverage: 5,
};

export const LEVERAGE = [1, 2, 5, 10, 20] as const;
export const STOP_LOSS = [0, 0.005, 0.01, 0.015, 0.02, 0.03, 0.05] as const;
