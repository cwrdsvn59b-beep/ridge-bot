export type Venue = "spot" | "linear";
export type Side = "buy" | "sell";
export type FeedKind = "bybit" | "public" | "sim";

export type StrategyId =
  | "trend_rsi"
  | "rsi_futures"
  | "rsi_reversal"
  | "ema_cross"
  | "macd_flip"
  | "bollinger_bounce"
  | "stoch_reversal"
  | "three_candle"
  | "majority";

export type Candle = {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
};

export type Market = {
  symbol: string;
  base: string;
  quote: "USDT";
  digits: number;
  qtyDigits: number;
  vol: number;
};

export type Signal = {
  side: Side;
  strength: number;
  reason: string;
  exit?: boolean;
};

export type Position = {
  side: Side;
  qty: number;
  entry: number;
  margin: number;
  stop?: number;
  take?: number;
  risk?: number;
  openedAt?: number;
  /** Fee paid on entry; counted in the trade result on close. */
  entryFee?: number;
  /** Highest / lowest price seen since the stop was last set (stop checks use only these). */
  seenHi?: number;
  seenLo?: number;
};

export type Trade = {
  id: string;
  venue: Venue;
  symbol: string;
  side: Side;
  action: "buy" | "sell" | "open" | "close" | "liq" | "stop" | "tp";
  qty: number;
  price: number;
  fee: number;
  notional: number;
  pnl?: number;
  source: "bot" | "manual";
  reason?: string;
  t: number;
};

export type BotLog = {
  id: string;
  t: number;
  kind: "signal" | "trade" | "settle" | "risk" | "info";
  text: string;
};

export type BotConfig = {
  strategy: StrategyId;
  notional: number;
  minStrength: number;
  cooldownSec: number;
  maxTrades: number;
  dailyLossLimit: number;
  maxConsecutiveLosses: number;
  leverage: number;
  stopLossPct: number;
  riskPct: number;
  takeProfitR: number;
  /** Auto stop range (fraction of price) used when no fixed stop preset is chosen. */
  stopMinPct?: number;
  stopMaxPct?: number;
  /** Target is never closer than this (fraction of price): it must pay the round-trip fee. */
  minTargetPct?: number;
  /** Close a trade that has not reached stop or target after this many minutes. */
  maxHoldMin?: number;
  /** Trend filter: only buy above / sell below the EMA of this many 1m closes (0 = off). */
  trendEma?: number;
};

export type Desk = {
  venue: Venue;
  symbol: string;
  interval: string;
  candles: Candle[];
  forming: Candle | null;
  lastPrice: number;
  cash: number;
  startCash: number;
  baseQty: number;
  avgCost: number;
  /** Spot long: stop raised after a closed bar ≥ 0.8R. Undefined when flat. */
  trailStop?: number;
  /** Spot: price extremes seen since the spot stop was last set. */
  spotSeenHi?: number;
  spotSeenLo?: number;
  /** UTC day (YYYY-MM-DD) the daily counters belong to. */
  day?: string;
  position: Position | null;
  sessionPnl: number;
  config: BotConfig;
  botOn: boolean;
  lastBarT: number;
  lastSignalAt: number;
  consecutiveLosses: number;
  tradesToday: number;
  history: Trade[];
  logs: BotLog[];
  equity: { t: number; v: number }[];
  feed: FeedKind;
};

export type Tape = {
  candles: Candle[];
  lastPrice: number;
  feed: FeedKind;
};
