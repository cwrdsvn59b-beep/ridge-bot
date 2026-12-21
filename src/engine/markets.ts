import type { BotConfig, Market } from "./types";

export const MARKETS: Market[] = [
  { symbol: "BTCUSDT", base: "BTC", quote: "USDT", digits: 2, qtyDigits: 5, vol: 18 },
  { symbol: "ETHUSDT", base: "ETH", quote: "USDT", digits: 2, qtyDigits: 4, vol: 1.4 },
  { symbol: "SOLUSDT", base: "SOL", quote: "USDT", digits: 3, qtyDigits: 2, vol: 0.22 },
  { symbol: "XRPUSDT", base: "XRP", quote: "USDT", digits: 4, qtyDigits: 1, vol: 0.002 },
  { symbol: "DOGEUSDT", base: "DOGE", quote: "USDT", digits: 5, qtyDigits: 0, vol: 0.0004 },
  { symbol: "BNBUSDT", base: "BNB", quote: "USDT", digits: 2, qtyDigits: 2, vol: 0.6 },
  { symbol: "ADAUSDT", base: "ADA", quote: "USDT", digits: 4, qtyDigits: 0, vol: 0.002 },
  { symbol: "LINKUSDT", base: "LINK", quote: "USDT", digits: 3, qtyDigits: 1, vol: 0.03 },
  { symbol: "AVAXUSDT", base: "AVAX", quote: "USDT", digits: 3, qtyDigits: 1, vol: 0.05 },
  { symbol: "SUIUSDT", base: "SUI", quote: "USDT", digits: 4, qtyDigits: 0, vol: 0.006 },
  { symbol: "LTCUSDT", base: "LTC", quote: "USDT", digits: 2, qtyDigits: 1, vol: 0.12 },
  // meme coins; Bybit quotes the smallest ones per 1000 coins
  { symbol: "1000PEPEUSDT", base: "1000PEPE", quote: "USDT", digits: 7, qtyDigits: 0, vol: 0.00002 },
  { symbol: "SHIB1000USDT", base: "SHIB1000", quote: "USDT", digits: 6, qtyDigits: 0, vol: 0.00003 },
  { symbol: "1000BONKUSDT", base: "1000BONK", quote: "USDT", digits: 6, qtyDigits: 0, vol: 0.00002 },
  { symbol: "WIFUSDT", base: "WIF", quote: "USDT", digits: 4, qtyDigits: 0, vol: 0.006 },
  { symbol: "1000FLOKIUSDT", base: "1000FLOKI", quote: "USDT", digits: 5, qtyDigits: 0, vol: 0.0006 },
];

export const MEME = new Set(["DOGEUSDT", "1000PEPEUSDT", "SHIB1000USDT", "1000BONKUSDT", "WIFUSDT", "1000FLOKIUSDT"]);

export function fmtPx(symbol: string, v: number): string {
  return v.toFixed(getMarket(symbol).digits);
}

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

// Backtested on 7 days of 1m Bybit candles (Dec 2026): 5-minute holds with ~0.2% stops lost on every
// strategy because fees were bigger than the moves. Wider brackets, longer holds and a trend filter
// cut the fee drag by ~90% and turned majority-vote positive on 5 of 6 meme/alt pairs.
export const DEFAULT_LINEAR: BotConfig = {
  ...WORKING,
  notional: 2000,
  leverage: 5,
  stopMinPct: 0.008,
  stopMaxPct: 0.012,
  minTargetPct: 0.015,
  maxHoldMin: 120,
  trendEma: 200,
};

export const LEVERAGE = [1, 2, 5, 10, 20] as const;
export const STOP_LOSS = [0, 0.005, 0.01, 0.015, 0.02, 0.03, 0.05] as const;
