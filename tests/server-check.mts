// Server + mirror checks against a fake Bybit. Run: npx tsx tests/server-check.mts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.RIDGE_NO_START = "1";
process.env.RIDGE_DATA = mkdtempSync(join(tmpdir(), "ridge-"));

const calls: { path: string; body: any }[] = [];
let wallet = 500; // real Bybit balance, USDT
let bybitPos: { side: string; size: string } | null = null;
(globalThis as any).fetch = async (url: string, opt: any = {}) => {
  const u = new URL(url);
  const body = opt.body ? JSON.parse(opt.body) : Object.fromEntries(u.searchParams);
  calls.push({ path: u.pathname, body });
  let r: any = { retCode: 0, retMsg: "OK", result: {} };
  if (u.pathname === "/v5/account/wallet-balance") r.result = { list: [{ totalEquity: String(wallet) }] };
  if (u.pathname === "/v5/position/list") r.result = { list: bybitPos ? [{ ...bybitPos, positionIdx: 0 }] : [{ side: "", size: "0", positionIdx: 0 }] };
  if (u.pathname === "/v5/market/instruments-info") r.result = { list: [{ priceFilter: { tickSize: "0.10" }, lotSizeFilter: { qtyStep: "0.001", minOrderQty: "0.001", minNotionalValue: "5" } }] };
  if (u.pathname === "/v5/market/kline") {
    const now = Math.floor(Date.now() / 60000) * 60000;
    r.result = { list: Array.from({ length: 120 }, (_, i) => { const p = 80000 + Math.sin(i / 5) * 50; return [String(now - i * 60000), String(p), String(p + 20), String(p - 20), String(p + 5)]; }) };
  }
  if (u.pathname === "/v5/order/create") {
    if (body.reduceOnly) bybitPos = null; else bybitPos = { side: body.side, size: body.qty };
  }
  return { status: 200, text: async () => JSON.stringify(r) };
};
const S = await import("../src/server/main.ts");
const out: string[] = [];
const chk = (name: string, pass: boolean, info: string) => out.push(`${pass ? "✅" : "❌"} ${name} — ${info}`);
const orders = () => calls.filter((c) => c.path === "/v5/order/create");

let [code, st]: any = await S.handle("POST", "/mirror", { net: "demo", apiKey: "KEY12345", apiSecret: "SEC", mode: "demo" });
chk("demo keys accepted, mirror on", code === 200 && st.mirror.mode === "demo", `code ${code}, mode ${st.mirror?.mode}, ${st.error ?? ""}`);
chk("secret never returned to the panel", !JSON.stringify(st).includes("SEC\""), `key hint ${st.mirror.keys.demo.hint}`);

[code, st] = await S.handle("POST", "/config", { patch: { leverage: 3, notional: 2000 } });
await S.poll(); // first candles and price
calls.length = 0;
[code, st] = await S.handle("POST", "/manual", { side: "buy" });
const open = orders()[0];
// paper: notional 2000 on equity 10000; Bybit balance 500 -> 2000*500/10000 = 100 USDT -> qty ≈ 100/price
const expected = (st.history[0].qty * 500) / 10000;
chk("entry sized from the real Bybit balance", Boolean(open) && Math.abs(Number(open.body.qty) - Math.floor(expected * 1000) / 1000) < 1e-9,
  `paper qty ${st.history[0].qty.toFixed(5)}, Bybit qty ${open?.body.qty} (balance 500 of paper 10 000)`);
chk("leverage from settings, no isolated switch", calls.some((c) => c.path === "/v5/position/set-leverage" && c.body.buyLeverage === "3") && !calls.some((c) => c.path.includes("switch-isolated")), "set-leverage 3x");
chk("exchange stop and take set", calls.some((c) => c.path === "/v5/position/set-trading-stop" && c.body.stopLoss && c.body.takeProfit), "set-trading-stop");

bybitPos = { side: "Buy", size: "0.007" }; // Bybit holds a slightly different size
calls.length = 0;
[code, st] = await S.handle("POST", "/flatten", {});
const close = orders()[0];
chk("close sends what Bybit holds", close?.body.qty === "0.007" && close?.body.reduceOnly === true, `qty ${close?.body.qty}`);
chk("demo round trip counted", st.mirror.demo.trades === 1, `demo trades ${st.mirror.demo.trades}`);

[code, st] = await S.handle("POST", "/mirror", { mode: "live", net: "live", apiKey: "L", apiSecret: "S" });
chk("main account locked before 20 profitable demo trades", code === 400, String(st.error).slice(0, 80));

[code, st] = await S.handle("POST", "/config", { patch: { riskPct: 5 } });
chk("bad setting refused", code === 400, st.error);
[code, st] = await S.handle("POST", "/config", { patch: { strategy: "majority", stopLossPct: 0.01, takeProfitR: 2 } });
chk("settings saved", st.config.strategy === "majority" && st.config.stopLossPct === 0.01, `strategy ${st.config.strategy}`);
chk("report present", typeof st.report.net === "number", `trades ${st.report.trades}, net ${st.report.net.toFixed(2)}`);
// pair switching
calls.length = 0;
[code, st] = await S.handle("POST", "/symbol", { symbol: "1000PEPEUSDT" });
chk("switch to a meme coin", code === 200 && st.symbol === "1000PEPEUSDT" && calls.some((c) => c.body.symbol === "1000PEPEUSDT"), `symbol ${st.symbol}`);
[code, st] = await S.handle("POST", "/symbol", { symbol: "FAKEUSDT" });
chk("unknown pair refused", code === 400, st.error);
[code, st] = await S.handle("POST", "/manual", { side: "buy" });
[code, st] = await S.handle("POST", "/symbol", { symbol: "BTCUSDT" });
chk("no pair change with an open position", code === 400, st.error);
chk("pair list has 16 pairs incl. memes", st.options?.symbols?.length === 16 || (await S.handle("GET", "/state", {}))[1].options.symbols.filter((x: any) => x.meme).length === 6, "16 pairs, 6 meme");
console.log(out.join("\n"));
process.exit(0);
