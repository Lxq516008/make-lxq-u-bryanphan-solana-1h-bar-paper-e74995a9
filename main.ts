// Slow-rotation trend bot for 1h Solana bars (long only, paper money).
//
// Idea: the house baseline is equal-weight buy-and-hold of the whole universe,
// fully invested from the first bar. To beat it over a 72h forward window this
// bot starts close to that posture but not identical, then rotates slowly:
//   1. First tradable bar: buy every priced symbol at 10% of equity each
//      (70% invested for a 7-symbol universe), keeping the rest as dry
//      powder. In a straight rally we are nearly as exposed as the baseline;
//      in a fall we already hold some cash.
//   2. Every bar, sell a holding outright when its trend is clearly broken
//      (6h return under -1.5% and below its 12-bar EMA, 12h return under
//      -2.5%, or worth 3.5% less than it cost). A sold symbol rests for 18
//      bars before it can be bought again, to avoid whipsaw churn.
//   3. Every 6 bars, deploy cash into the strongest names (scored by 12h
//      return plus half the EMA gap) up to target weights of 24% / 20% /
//      16% for the top three (under the 25% weight cap), only when the name
//      itself is in a confirmed uptrend (12h return over +0.5%, above its
//      EMA, 6h return positive) and at least 3 universe names share a
//      positive 12h return, and only in chunks of at least 3%
//      of equity so fees (10 bps + 5 bps slippage each way) stay trivial.
// Rebalancing at most every 6 hours keeps trade count low (roughly 10-25
// fills over 72 bars) and drawdown is cut by the trend exits rather than by
// tight stops that hourly noise would trigger. Everything is deterministic:
// no clock, no randomness, float math on closes only.

import { runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const INIT_WEIGHT = 0.1; // per symbol on the first tradable bar
const CHECK_EVERY = 6; // bars between rotation checks
const EMA_SPAN = 12;
const COOLDOWN_BARS = 18; // rest after a sale before re-entry
const TARGETS = [0.24, 0.2, 0.16]; // top-3 target weights
const MIN_ADD = 0.03; // smallest top-up, as a fraction of equity
const MAX_SLIPPAGE_BPS = 150;

interface Series {
  closes: number[];
  ema: number;
  cooldownUntil: number; // seq before which re-entry is blocked
}

const series = new Map<string, Series>();
let started = false;

function push(symbol: string, close: number): Series {
  let s = series.get(symbol);
  if (s === undefined) {
    s = { closes: [], ema: close, cooldownUntil: -1 };
    series.set(symbol, s);
  }
  s.closes.push(close);
  const alpha = 2 / (EMA_SPAN + 1);
  s.ema += alpha * (close - s.ema);
  return s;
}

/** Return over the last `bars` closes (fewer early on); 0 with <2 closes. */
function trailingReturn(s: Series, bars: number): number {
  const n = s.closes.length;
  if (n < 2) return 0;
  const back = Math.min(bars, n - 1);
  return s.closes[n - 1]! / s.closes[n - 1 - back]! - 1;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) push(bar.symbol, Number(bar.c));
    if (state.warmingUp) return [];
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    const symbols = state.hello.symbols.map((s) => s.symbol);

    // 1. Opening posture: near-baseline exposure plus a cash reserve.
    if (!started) {
      const priced = symbols.filter((sym) => state.close(sym) !== null);
      if (priced.length === 0) return [];
      started = true;
      const slice = BigInt(Math.floor(Number(state.equity) * INIT_WEIGHT));
      if (slice < minNotional) return [];
      return priced.map(
        (symbol): BuyInput => ({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS }),
      );
    }

    // 2. Exits are checked every bar; entries only on rotation checks.
    const rotationBar = state.seq % CHECK_EVERY === 0;

    const equity = Number(state.equity);
    const scored = symbols
      .filter((sym) => series.has(sym) && state.close(sym) !== null)
      .map((sym) => {
        const s = series.get(sym)!;
        const last = s.closes[s.closes.length - 1]!;
        const gap = last / s.ema - 1;
        return {
          sym,
          s,
          ret6: trailingReturn(s, 6),
          ret12: trailingReturn(s, 12),
          gap,
          score: trailingReturn(s, 12) + 0.5 * gap,
        };
      })
      .sort((a, b) => b.score - a.score);

    const orders: (SellInput | BuyInput)[] = [];

    // Exits first: broken trend or a position down 4% from cost.
    for (const row of scored) {
      const held = state.positions.get(row.sym);
      if (held === undefined) continue;
      const value = state.value(row.sym, held.qty);
      const broken =
        (row.ret6 < -0.015 && row.gap < 0) || row.ret12 < -0.025 || value * 1000n < held.cost * 965n;
      if (broken) {
        orders.push({ side: 'sell', symbol: row.sym, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        row.s.cooldownUntil = state.seq + COOLDOWN_BARS;
      }
    }

    // Entries / top-ups: strongest names with a positive 6h drift, funded
    // only by cash already on hand (sale proceeds land at the next open).
    let cash = Number(state.cash);
    const breadth = scored.filter((row) => row.ret12 > 0).length;
    scored.forEach((row, rank) => {
      if (!rotationBar || rank >= TARGETS.length || breadth < 3) return;
      if (row.ret6 <= 0 || row.ret12 <= 0.005 || row.gap <= 0 || state.seq < row.s.cooldownUntil) return;
      const held = state.positions.get(row.sym);
      const heldValue = held === undefined ? 0 : Number(state.value(row.sym, held.qty));
      // A position being sold this reply is on its way out; do not top it up.
      if (orders.some((o) => o.side === 'sell' && o.symbol === row.sym)) return;
      const want = TARGETS[rank]! * equity - heldValue;
      const spend = Math.min(want, cash, Number(state.weightRoom(row.sym)));
      if (spend < MIN_ADD * equity) return;
      const amount = BigInt(Math.floor(spend));
      if (amount < minNotional) return;
      orders.push({ side: 'buy', symbol: row.sym, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= spend;
    });

    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
