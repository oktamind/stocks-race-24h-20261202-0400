// Tri-Rotate: cross-sectional 4-hour momentum rotation across the four xStocks,
// with staged exits, one profit-take per position, and a 1-hour tactical trim/top-up.
//
// Idea (own design; the house baselines were studied first, none of their code is reused):
// 1-minute moves on these pools are mostly noise (a full round trip costs ~42 bps while
// the median non-flat 1-minute move is 1-6 bps), so the edge lives at the multi-hour scale:
// the dev window's money was in slow 4-hour trends (NVDAX +400 bp over 4h, TSLAX +213 bp).
// The bot therefore ranks the four assets by their trailing 240-bar (4h) return, holds the
// top 3 that clear +60 bp, rebalances every 30 bars to equal weight (equity/3 each, capped
// at 50% of equity), and otherwise stays out. Exits are staged (sell half when an asset
// leaves the wanted set, the rest at the next rebalance) so a one-bar ranking flicker does
// not dump a whole position; each position banks half once at +200 bp over cost; and every
// 15 bars a tactical layer trims a third of any held asset whose 60-bar return fell below
// -80 bp, or tops up a third of the weight room of one whose 60-bar return tops +200 bp.
// The three layers together give ~30 trades on the dev window (the race guardrail needs
// >= 20) while the slow core keeps the drawdown near 1%.
//
//   - All decisions use only closes the bot has been sent (history indexed by batch seq;
//     a symbol with a missing bar at either end of a lookback is not ranked that bar).
//   - Orders are sized against intra-reply planned quantities and cash (a sell's proceeds
//     never fund a buy of the same reply; buys never push a position past its target or
//     the 50% weight cap; sells never exceed the planned holding), so the harness never
//     has to reject one for cash, weight or position.
//   - Every order caps its slippage at 100 bp from the latest close it was decided on.
//   - Deterministic: float64 arithmetic only, no clock, no environment, no randomness.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';

/** Trailing-return lookback for the cross-sectional ranking, in bars (4 hours). */
const LOOKBACK_BARS = 240;
/** Rebalance cadence, in bars. */
const REBALANCE_BARS = 30;
/** How many of the four assets the bot holds at most. */
const TOP_N = 3;
/** An asset must have gained at least this many bp over LOOKBACK_BARS to be wanted. */
const MIN_RETURN_BPS = 60;
/** Bank half a position once, when its value reaches this many bp over its cost. */
const PROFIT_TAKE_BPS = 200;
/** Tactical layer cadence, in bars, and the 60-bar return that triggers it. */
const TACTICAL_EVERY_BARS = 15;
const TACTICAL_LOOKBACK_BARS = 60;
const TRIM_BELOW_BPS = -80;
const TOPUP_ABOVE_BPS = 200;
/** A trim/top-up moves this share (1/3) of the position / weight room. */
const TACTICAL_SHARE = 3n;
/** Every order's max slippage from the close it was decided on, in bp. */
const MAX_SLIPPAGE_BPS = 100;

/** Each symbol's close as of every batch so far (null before its first bar / on a gap). */
const history = new Map<string, (number | null)[]>();
/** Per-symbol flags: profit-take already banked; staged exit half-way out. */
const flags = new Map<string, { took: boolean; exiting: boolean }>();

function flag(symbol: string): { took: boolean; exiting: boolean } {
  let f = flags.get(symbol);
  if (f === undefined) flags.set(symbol, (f = { took: false, exiting: false }));
  return f;
}

/** The symbol's trailing return over `bars` bars ending at batch `seq`, in bp, or null. */
function trailingReturn(symbol: string, seq: number, bars: number): number | null {
  const closes = history.get(symbol);
  if (closes === undefined) return null;
  const now = closes[seq];
  const then = closes[seq - bars];
  if (now === null || now === undefined || then === null || then === undefined || then === 0) return null;
  return (now / then - 1) * 10000;
}

await runBars({
  onBatch(state: BarsState, batch) {
    for (const { symbol } of state.hello.symbols) {
      const closes = history.get(symbol) ?? [];
      const c = state.close(symbol);
      closes.push(c === null ? null : Number(c));
      history.set(symbol, closes);
    }
    if (state.warmingUp) return [];
    const { caps, fees } = state.hello;
    const k = batch.seq;

    // Intra-reply accounting: planned quantities, planned buys and cash, so no order
    // can overrun the position, the weight cap or the cash on hand.
    const plannedQty = new Map<string, bigint>();
    for (const [symbol, p] of state.positions) plannedQty.set(symbol, p.qty);
    const plannedBuys = new Map<string, bigint>();
    let plannedCash = state.cash;
    const orders: OrderInput[] = [];
    const soldThisReply = new Set<string>();

    const weightRoom = (symbol: string): bigint => {
      const target = state.equity / BigInt(TOP_N);
      const cap = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
      const room = (target < cap ? target : cap) - state.value(symbol, plannedQty.get(symbol) ?? 0n) - (plannedBuys.get(symbol) ?? 0n);
      return room > 0n ? room : 0n;
    };

    if (k < LOOKBACK_BARS) return [];

    // Tactical layer: every 15 bars, trim a weak held asset or top up a strong one.
    if (k % TACTICAL_EVERY_BARS === 0 && k >= TACTICAL_LOOKBACK_BARS) {
      for (const { symbol } of state.hello.symbols) {
        const q = plannedQty.get(symbol) ?? 0n;
        if (q === 0n) continue;
        const r60 = trailingReturn(symbol, k, TACTICAL_LOOKBACK_BARS);
        if (r60 === null) continue;
        if (r60 < TRIM_BELOW_BPS) {
          const qty = q / TACTICAL_SHARE;
          if (qty > 0n) {
            orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
            plannedQty.set(symbol, q - qty);
            soldThisReply.add(symbol);
          }
        } else if (r60 > TOPUP_ABOVE_BPS) {
          const capRoom = (BigInt(caps.max_weight_bps) * state.equity) / BPS - state.value(symbol, q) - (plannedBuys.get(symbol) ?? 0n);
          const amt = capRoom > 0n ? (capRoom / TACTICAL_SHARE < plannedCash ? capRoom / TACTICAL_SHARE : plannedCash) : 0n;
          if (amt >= BigInt(fees.min_notional_quote_units)) {
            orders.push({ side: 'buy', symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS });
            plannedCash -= amt;
            plannedBuys.set(symbol, (plannedBuys.get(symbol) ?? 0n) + amt);
          }
        }
      }
    }

    // Rebalance: rank by the 240-bar return, hold the top 3 clearing +60 bp.
    if (k % REBALANCE_BARS !== 0) return orders;
    const ranked: { symbol: string; ret: number }[] = [];
    for (const { symbol } of state.hello.symbols) {
      const ret = trailingReturn(symbol, k, LOOKBACK_BARS);
      if (ret !== null) ranked.push({ symbol, ret });
    }
    ranked.sort((a, b) => (b.ret - a.ret !== 0 ? b.ret - a.ret : 0));
    const want = ranked.slice(0, TOP_N).filter((x) => x.ret > MIN_RETURN_BPS).map((x) => x.symbol);

    for (const { symbol } of state.hello.symbols) {
      const q = plannedQty.get(symbol) ?? 0n;
      if (q === 0n) continue;
      const f = flag(symbol);
      const held = state.positions.get(symbol)!;
      if (!want.includes(symbol)) {
        if (!f.exiting) {
          const qty = q / 2n;
          orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          plannedQty.set(symbol, q - qty);
          soldThisReply.add(symbol);
          f.exiting = true;
        } else {
          orders.push({ side: 'sell', symbol, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS });
          plannedQty.set(symbol, 0n);
          soldThisReply.add(symbol);
          f.exiting = false;
          f.took = false;
        }
        continue;
      }
      f.exiting = false;
      const valueNow = state.value(symbol, q);
      if (!f.took && Number(valueNow) >= Number(held.cost) * (1 + PROFIT_TAKE_BPS / 10000)) {
        const qty = q / 2n;
        orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        plannedQty.set(symbol, q - qty);
        soldThisReply.add(symbol);
        f.took = true;
      }
    }

    for (const symbol of want) {
      if (soldThisReply.has(symbol)) continue;
      const room = weightRoom(symbol);
      const amt = room < plannedCash ? room : plannedCash;
      if (amt >= BigInt(fees.min_notional_quote_units)) {
        orders.push({ side: 'buy', symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS });
        plannedCash -= amt;
        plannedBuys.set(symbol, (plannedBuys.get(symbol) ?? 0n) + amt);
        if ((plannedQty.get(symbol) ?? 0n) === 0n) flag(symbol).took = false;
      }
    }
    return orders;
  },
});
