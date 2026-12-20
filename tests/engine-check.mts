// Ridge before/after checks. Run: tsx check.ts <repo>
const repo = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const E = await import(`${repo}/src/engine/engine.ts`);
const { seedHistory, openCandle, applyTick } = await import(`${repo}/src/engine/market.ts`);
const results: [string, boolean, string][] = [];
const ok = (name: string, pass: boolean, info = "") => results.push([name, pass, info]);

function desk() {
  const d = E.emptyDesk("linear");
  d.candles = seedHistory(80000, 18, 60, 120, 7);
  d.lastPrice = d.candles[d.candles.length - 1].c;
  d.feed = "bybit";
  return d;
}

// 1. user settings survive a bar
{
  let d = desk();
  d = E.patchConfig(d, { riskPct: 0.01, cooldownSec: 120, maxConsecutiveLosses: 9, dailyLossLimit: 500, minStrength: 0.9 });
  const last = d.candles[d.candles.length - 1];
  d = E.onNewBar(d, { t: last.t + 60000, c: last.c });
  const c = d.config;
  ok("settings kept after a bar", c.riskPct === 0.01 && c.cooldownSec === 120 && c.maxConsecutiveLosses === 9 && c.dailyLossLimit === 500 && c.minStrength === 0.9,
    `risk ${c.riskPct} cooldown ${c.cooldownSec} streak ${c.maxConsecutiveLosses} daily ${c.dailyLossLimit} strength ${c.minStrength}`);
}

// 2. breakeven stop not hit by a low from before the move
{
  let d = desk();
  const p0 = d.lastPrice;
  d.forming = openCandle(Date.now(), p0);
  d = E.execute(d, "buy", "manual");
  const pos = d.position;
  // the same minute already dipped 0.1% below entry before the rally (Bybit candle low)
  d.forming = applyTick(d.forming, p0 * 0.999);
  d.lastPrice = p0 * 0.999;
  d = E.applyPrice(d, p0 * 1.0001, Date.now()); // back up
  const up = pos.entry + pos.risk * 1.05; // +1.05R -> stop to breakeven
  d = E.applyPrice(d, up, Date.now());
  ok("breakeven move does not close the trade at once", d.position != null,
    d.position ? `still open, stop ${d.position.stop.toFixed(1)}` : `closed: ${d.history[0].reason} ${d.history[0].pnl?.toFixed(2)}`);
}

// 3. trade result includes the entry fee
{
  let d = desk();
  const cash0 = d.cash;
  d = E.execute(d, "buy", "manual");
  d = E.closePosition(d);
  const pnl = d.history[0].pnl;
  const realChange = d.cash - cash0;
  ok("trade P&L = real change of the balance", Math.abs(pnl - realChange) < 1e-6, `P&L ${pnl.toFixed(4)} vs balance change ${realChange.toFixed(4)}`);
}

// 4. trade counter counts round trips, not every fill
{
  let d = desk();
  for (let i = 0; i < 3; i++) { d = E.execute(d, "buy", "manual"); d = E.closePosition(d); }
  ok("3 round trips = 3 trades", d.tradesToday === 3, `tradesToday ${d.tradesToday}`);
}

// 5. daily loss limit resets the next day
{
  let d = desk();
  d.sessionPnl = -1000; d.consecutiveLosses = 1; d.tradesToday = 30;
  d.day = "2000-01-01";
  const last = d.candles[d.candles.length - 1];
  d = E.onNewBar(d, { t: last.t + 60000, c: last.c });
  ok("daily limits reset on a new day", d.sessionPnl === 0 && d.tradesToday === 0 && d.botOn, `sessionPnl ${d.sessionPnl} trades ${d.tradesToday} botOn ${d.botOn}`);
}

// 6. stop preset from the ticket is used
{
  let d = desk();
  d = E.patchConfig(d, { stopLossPct: 0.01 });
  d = E.execute(d, "buy", "manual");
  const distPct = (d.position.entry - d.position.stop) / d.position.entry * 100;
  ok("1% stop preset gives a 1% stop", Math.abs(distPct - 1) < 0.01, `stop distance ${distPct.toFixed(3)}%`);
}

// 7. arming after a loss streak keeps the bot on
{
  let d = desk();
  d.consecutiveLosses = 4; d.botOn = false;
  d = E.armDesk(d);
  ok("Autopilot on after a loss streak stays on", d.botOn, `botOn ${d.botOn}`);
}

// 8. breakeven really covers both fees
{
  let d = desk();
  d = E.execute(d, "buy", "manual");
  const pos = d.position;
  d = E.applyPrice(d, pos.entry + pos.risk * 1.05, Date.now());
  const be = d.position?.stop ?? 0;
  d = E.applyPrice(d, be, Date.now()); // falls back to the breakeven stop
  const pnl = d.history[0].pnl ?? NaN;
  ok("breakeven exit is not a loss", pnl >= -1e-6, `result at breakeven ${pnl.toFixed(4)} USDT`);
}

for (const [n, p, i] of results) console.log(`${p ? "✅" : "❌"} ${n} — ${i}`);
