// Wall clock for the engine. Backtests replace it with the candle time.
let source: () => number = () => Date.now();
export const nowMs = (): number => source();
export function setClock(fn: (() => number) | null): void {
  source = fn ?? (() => Date.now());
}
