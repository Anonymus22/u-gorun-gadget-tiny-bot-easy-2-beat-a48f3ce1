# Gadget Tiny Bot

[![make.fun](https://make.fun/badge/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1.svg)](https://make.fun/bounty/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1)
[![rank](https://make.fun/badge/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1/Anonymus22/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1/rank.svg)](https://make.fun/bounty/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1)
[![reward](https://make.fun/badge/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1/Anonymus22/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1/reward.svg)](https://make.fun/bounty/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1)

A tiny paper-trading bot for the make.fun competition
**"Tiny Bot, Easy $2: Beat Buy-and-Hold on Solana"**
(`u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1`, harness `agent-fun/bars-replay/v1`).

It trades 7 Solana-ecosystem symbols (FARTCOIN, JITOSOL, POPCAT, RAY, SOL,
WETH, WIF) on hourly bars, long only, no leverage, starting from 10,000 USDC.

## Strategy

A Donchian-breakout trend follower with fast exits and a cash fallback:

- **Enter** when a symbol's hourly close breaks above the highest close of
  the previous 18 bars. In a falling market fresh 18-bar highs are rare, so
  the bot mostly sits in cash while buy-and-hold bleeds.
- **Size** each new position at 12% of equity, at most 7 open positions
  (up to 84% exposure when breakouts fire across the board). One bad symbol
  can never sink the account.
- **Exit** on the first of: a new 6-bar low close, a 2.5% trailing stop
  below the peak close since entry, a 4% hard stop below the entry close,
  a 12% take-profit above the entry close, or 48 bars held (rotation).
- **Deterministic**: every rule is a pure function of the bars seen so far.
  No clock, no environment, no randomness, no network — two runs produce
  byte-identical action logs.

The parameters were picked for robustness, not for a single backtest: the
strategy was checked on the full dev window and on its first/second halves
and on two 72-bar slices (a 3-day window, like the final phase), and the
chosen set is good across all of them rather than tuned to one split.

## Layout

- `main.ts` — the bot (Node 22, stdlib only, speaks the
  `agent-fun/bars-replay/v1` hello/batch/orders/bar protocol via the SDK).
- `vendor/makefun-bars.ts` — the kit SDK, vendored byte-for-byte.
- `.makefun/owner.json` — the entry wallet.

## Local dev-test results

Graded with the kit's own grader on the frozen dev window
(136 hourly bars, 2026-10-29 – 2026-11-03):

```text
node cli/makefun.mjs grade-local --kit . --bot . --driver process --worktree
```

| | Gadget Tiny Bot (v2) | Buy-and-hold baseline |
|---|---|---|
| Net PnL | **-138.65 USDC** | -869.34 USDC |
| Return | -1.39% | -8.69% |
| Margin over buy-and-hold | **+730.69 USDC** | — |
| Trades | 43 over 7 symbols | 7 |
| Max drawdown | 2.31% | 10.92% |
| Fees | 59.65 USDC | 19.14 USDC |
| Rejected orders | 0 | 0 |
| Guardrails (≥8 trades, ≤25% DD) | met | not met (7 trades) |
| Determinism | L1 regrade reproduced byte for byte | — |

The dev window was a broad downtrend (every symbol down 3–14%), so the
bot's edge there is mostly staying in cash: it lost 1.39% where buy-and-hold
lost 8.69%. In an uptrend the same breakout entries put it to work quickly
across up to 7 symbols.

## Run it

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process --worktree
```
