// Bybit v5 REST for the server: public candles and signed private calls (demo or main account).
import { createHmac } from "node:crypto";
import { uniqueCandles } from "../engine/market";
import type { Candle, Tape } from "../engine/types";

export type Net = "demo" | "live";
export type Keys = { apiKey: string; apiSecret: string };
export type BybitResp<T = unknown> = { retCode: number; retMsg: string; result?: T };

const PUBLIC = "https://api.bybit.com";
const HOST: Record<Net, string> = { demo: "https://api-demo.bybit.com", live: "https://api.bybit.com" };

async function getJson(url: string, init?: RequestInit, timeoutMs = 10_000): Promise<{ status: number; text: string }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ac.signal });
    return { status: res.status, text: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}

/** 1-minute (or other) candles from the main exchange. The newest one is still forming. */
export async function klines(symbol: string, interval: string, limit = 200): Promise<Tape> {
  const { text } = await getJson(
    `${PUBLIC}/v5/market/kline?category=linear&symbol=${symbol}&interval=${interval}&limit=${limit}`,
  );
  const j = JSON.parse(text) as BybitResp<{ list?: string[][] }>;
  if (j.retCode !== 0 || !j.result?.list?.length) throw new Error(`свечи: ${j.retMsg || "пустой ответ"}`);
  const candles: Candle[] = uniqueCandles(
    j.result.list.map((r) => ({ t: Number(r[0]), o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]) })),
  );
  const last = candles[candles.length - 1]!;
  return { candles, lastPrice: last.c, feed: "bybit" };
}

export type Instrument = { tickSize: number; qtyStep: number; minQty: number; minNotional: number };

export async function instrument(symbol: string): Promise<Instrument> {
  const { text } = await getJson(`${PUBLIC}/v5/market/instruments-info?category=linear&symbol=${symbol}`);
  const j = JSON.parse(text) as BybitResp<{
    list?: { priceFilter?: { tickSize?: string }; lotSizeFilter?: { qtyStep?: string; minOrderQty?: string; minNotionalValue?: string } }[];
  }>;
  const row = j.result?.list?.[0];
  if (j.retCode !== 0 || !row) throw new Error(`инструмент ${symbol}: ${j.retMsg}`);
  return {
    tickSize: Number(row.priceFilter?.tickSize ?? 0.1),
    qtyStep: Number(row.lotSizeFilter?.qtyStep ?? 0.001),
    minQty: Number(row.lotSizeFilter?.minOrderQty ?? 0.001),
    minNotional: Number(row.lotSizeFilter?.minNotionalValue ?? 5),
  };
}

export async function signed<T = unknown>(
  net: Net,
  keys: Keys,
  method: "GET" | "POST",
  path: string,
  params: Record<string, string | number | boolean>,
): Promise<BybitResp<T>> {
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
      "content-type": "application/json",
    },
    body: method === "POST" ? body : undefined,
  });
  try {
    const j = JSON.parse(text) as BybitResp<T>;
    return { retCode: j.retCode ?? -1, retMsg: j.retMsg ?? "", result: j.result };
  } catch {
    return { retCode: -1, retMsg: `ответ ${status}: ${text.slice(0, 120)}` };
  }
}

export function floorStep(x: number, step: number): number {
  const n = Math.floor(x / step + 1e-9);
  return Number((n * step).toFixed(Math.max(0, Math.ceil(-Math.log10(step)))));
}

export function roundTick(x: number, tick: number): string {
  const d = Math.max(0, Math.ceil(-Math.log10(tick)));
  return (Math.round(x / tick) * tick).toFixed(d);
}
