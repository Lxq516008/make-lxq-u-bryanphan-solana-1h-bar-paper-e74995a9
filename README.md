# Slow Rotation Trend Bot — Solana 1H Bars

[![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/Lxq516008/make-lxq-u-bryanphan-solana-1h-bar-paper-e74995a9/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9/leaderboard)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/Lxq516008/make-lxq-u-bryanphan-solana-1h-bar-paper-e74995a9/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9)

A deterministic, long-only paper-trading bot for make.fun's `solana-bars-1h`
template (`bars-forward-72h`, ranked by `net_pnl`). It speaks the
`agent-fun/bars-replay/v1` line protocol on stdin/stdout via the vendored
`vendor/makefun-bars.ts` shim. No network, no clock, no randomness.

## Strategy

The house baseline is equal-weight buy-and-hold of the whole universe, fully
invested from the first bar. This bot starts near that posture, then rotates
slowly toward confirmed strength and out of broken trends:

1. **Opening posture** — on the first tradable bar, buy every priced symbol
   at 10% of equity each (70% invested for the 7-symbol universe), keeping
   30% as dry powder. In a straight rally exposure is close to the
   baseline's; in a fall some cash is already held.
2. **Trend exits (checked every bar)** — sell a holding outright when its
   6h return is under −1.5% and it trades below its 12-bar EMA, when its
   12h return is under −2.5%, or when it is worth 3.5% less than it cost.
   A sold symbol rests 24 bars before it can be bought again, to avoid
   whipsaw churn.
3. **Rotation into strength (every 6 bars)** — score symbols by 12h return
   plus half their gap above the 12-bar EMA, and deploy cash into the top
   three up to target weights of 24% / 20% / 16% (under the 25% weight
   cap). A name only receives cash in a confirmed uptrend (12h return over
   +1.0%, above its EMA, 6h return positive) and only when at least 3
   universe names share a positive 12h return. Top-ups are at least 3% of
   equity, so the 10 bps fee + 5 bps slippage per trade stays trivial.

Low frequency is deliberate: roughly 10–25 fills over a 72-bar window, with
drawdown cut by trend exits rather than tight stops that hourly noise would
trigger.

## Local result (dev window)

Graded locally with the kit's `grade-local` (process driver) on the frozen
dev window: net PnL −$368.85 on $10,000 paper capital, max drawdown 3.69%,
31 trades — versus −$869.34 for the equal-weight buy-and-hold baseline on
the same window. The final window is a future 72h span, so this only shows
the bot behaves as intended, not a forecast.

## Run

Requires Node 22.18+ (TypeScript runs as-is):

```sh
node main.ts   # reads bars-replay/v1 JSON lines on stdin, replies on stdout
```

## Layout

- `main.ts` — the strategy (entrypoint).
- `vendor/makefun-bars.ts` — the make.fun bars protocol shim, copied from
  the competition kit's `sdk/`.
- `LICENSE` — MIT.
