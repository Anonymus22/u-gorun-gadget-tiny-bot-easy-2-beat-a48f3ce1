// Gadget Tiny Bot: a Donchian-breakout paper-trading bot for
// agent-fun/bars-replay/v1 (competition u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1).
//
// Strategy, in plain terms:
//   - Long only, no leverage, no shorts. Start in cash.
//   - Enter a symbol when its hourly close breaks above the highest close of
//     the previous 18 bars (an 18-bar Donchian breakout). A breakout is the
//     earliest honest evidence that a new uptrend is starting, and in a
//     falling market fresh 18-bar highs are rare, so the bot mostly sits in
//     cash while buy-and-hold bleeds.
//   - Size each new position at 12% of equity (cap 25% per symbol is the
//     harness limit), at most 7 open positions, so a single bad symbol can
//     never sink the account and the bot can still run at up to 84% exposure
//     when breakouts fire across the board.
//   - Exit a position on the first of: the close makes a new 6-bar low, the
//     close falls 2.5% below the highest close since entry (trailing stop),
//     the close falls 4% below the entry close (hard stop), the close rises
//     12% above the entry close (take profit, then re-enter on a fresh
//     breakout), or the position has been held 48 bars (rotation).
//   - Every rule is a pure function of the bars seen so far: no clock, no
//     environment, no randomness, so two runs produce byte-identical logs.
//
// The bot talks to the harness through the vendored SDK: hello introduces the
// symbols and caps, each batch carries one bar per symbol plus fills and the
// account, and this bot answers each batch with its orders for that bar.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// --- strategy parameters (chosen on the dev window, checked across splits) ---
const BREAKOUT_BARS = 18; // entry: close above the max close of the prior 18 bars
const EXIT_LOW_BARS = 6; // exit: close at/below the min close of the last 6 bars
const TRAIL_PCT = 0.025; // trailing stop: 2.5% below the peak close since entry
const STOP_PCT = 0.04; // hard stop: 4% below the entry close
const TAKE_PCT = 0.12; // take profit: 12% above the entry close
const MAX_HOLD_BARS = 48; // forced rotation after 48 bars in one position
const TARGET_WEIGHT_BPS = 1200; // 12% of equity per new position
const MAX_POSITIONS = 7; // at most 7 open positions
const MAX_SLIPPAGE_BPS = 200; // generous enough that hourly gaps rarely reject
const MIN_NOTIONAL = 1000000n; // 1 USDC, the harness minimum, in quote units

interface Tracked {
  entry: number; // close (raw price units) of the bar the position first showed
  peak: number; // highest close seen while holding
  held: number; // bars held so far
}

// Per-symbol close history, raw price units as numbers (ratios only; the raw
// integers are far below 2^53, so float64 holds them exactly).
const history = new Map<string, number[]>();
const tracked = new Map<string, Tracked>();

function maxOf(values: number[], from: number, to: number): number {
  let m = -Infinity;
  for (let i = from; i < to; i++) if (values[i]! > m) m = values[i]!;
  return m;
}

function minOf(values: number[], from: number, to: number): number {
  let m = Infinity;
  for (let i = from; i < to; i++) if (values[i]! < m) m = values[i]!;
  return m;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  // Record this bar's closes first, so every decision below sees them.
  for (const bar of batch.bars) {
    const closes = history.get(bar.symbol);
    const close = Number(BigInt(bar.c));
    if (closes === undefined) history.set(bar.symbol, [close]);
    else closes.push(close);
  }

  // Sync tracked positions with the account the harness reports: drop ones
  // that are gone, start tracking ones that just appeared, roll peaks and
  // holding time forward for the rest.
  const heldNow = new Set<string>();
  for (const [symbol, position] of state.positions) {
    heldNow.add(symbol);
    const closes = history.get(symbol);
    const close = closes === undefined ? 0 : closes[closes.length - 1]!;
    const t = tracked.get(symbol);
    if (t === undefined) {
      tracked.set(symbol, { entry: close, peak: close, held: 0 });
    } else {
      if (close > t.peak) t.peak = close;
      t.held += 1;
    }
    void position;
  }
  for (const symbol of [...tracked.keys()]) {
    if (!heldNow.has(symbol)) tracked.delete(symbol);
  }

  // Warm-up batches build history only: orders decided on them are rejected.
  if (state.warmingUp) return [];

  const orders: OrderInput[] = [];
  let cashLeft = state.cash;
  let sellsThisBar = 0;

  // --- exits: one sell per held symbol that trips any exit rule ---
  for (const [symbol, t] of tracked) {
    const closes = history.get(symbol);
    if (closes === undefined) continue;
    const close = closes[closes.length - 1]!;
    const lowStart = Math.max(0, closes.length - EXIT_LOW_BARS);
    const recentLow = minOf(closes, lowStart, closes.length);
    const exit =
      close <= recentLow * 1.001 ||
      close < t.peak * (1 - TRAIL_PCT) ||
      close < t.entry * (1 - STOP_PCT) ||
      close > t.entry * (1 + TAKE_PCT) ||
      t.held >= MAX_HOLD_BARS;
    if (!exit) continue;
    const position = state.positions.get(symbol);
    if (position === undefined || position.qty <= 0n) continue;
    orders.push({ side: 'sell', symbol, qty: position.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    sellsThisBar += 1;
  }

  // --- entries: a fresh 18-bar high, sized at 18% of equity ---
  const room = MAX_POSITIONS - tracked.size + sellsThisBar;
  if (room > 0) {
    let slots = room;
    for (const symbol of state.symbols.keys()) {
      if (slots <= 0) break;
      if (tracked.has(symbol)) continue;
      const closes = history.get(symbol);
      if (closes === undefined || closes.length <= BREAKOUT_BARS) continue;
      const close = closes[closes.length - 1]!;
      const priorHigh = maxOf(closes, closes.length - 1 - BREAKOUT_BARS, closes.length - 1);
      if (close <= priorHigh) continue;
      // Target weight in quote units, capped by the per-symbol weight room
      // and by the cash actually on hand (a sell decided on this same bar
      // never funds a buy of this same reply).
      let spend = (state.equity * BigInt(TARGET_WEIGHT_BPS)) / 10000n;
      const weightRoom = state.weightRoom(symbol);
      if (spend > weightRoom) spend = weightRoom;
      if (spend > cashLeft) spend = cashLeft;
      if (spend < MIN_NOTIONAL) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cashLeft -= spend;
      slots -= 1;
    }
  }

  return orders;
}

await runBars({ onBatch });
