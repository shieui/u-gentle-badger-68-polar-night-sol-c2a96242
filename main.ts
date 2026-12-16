// Polar Night: a cross-sectional momentum rotation over hourly bars.
//
// Every second bar the bot ranks the universe by blended, volatility-scaled
// momentum over the last 20 and 48 hours (shorter until that much history
// exists), keeps the strongest names, and moves halfway toward rank
// weights. Short-horizon chasing churns fees; the long horizons are the
// signal, and partial steps keep any single bar's timing from dominating.
// It is long-only, deterministic, and reads nothing but the bars it is fed.

import { runBars } from './vendor/makefun-bars.ts';

const REBALANCE_EVERY = 2; // bars between portfolio reviews
const FIRST_REVIEW = 3; // bars of history before the first review
const MAX_NAMES = 4;
const RANK_WEIGHTS = [0.245, 0.24, 0.235, 0.23]; // of equity, each under the 25% cap
const MIN_TRADE_FRACTION = 0.025; // ignore adjustments under 2.5% of equity
const STEP_FRACTION = 0.5; // close half the gap to target at each review
const MAX_SLIPPAGE_BPS = 250; // hourly bars jump; a tight bound only rejects
const STOP_LOSS = 0.94; // exit a name worth under 94% of what it cost
const DRAWDOWN_BRAKE = 0.06; // halve target weights past a 6% equity drawdown

// Close history per symbol, oldest first, in raw price units as numbers.
// Ratios are all the strategy needs, so float precision is plenty.
const closes = new Map();
let peakEquity = 0;

function recordBars(batch) {
  for (const bar of batch.bars) {
    let series = closes.get(bar.symbol);
    if (series === undefined) {
      series = [];
      closes.set(bar.symbol, series);
    }
    series.push(Number(bar.c));
    if (series.length > 96) series.shift();
  }
}

function logReturn(series, hours) {
  const n = series.length;
  if (hours < 1 || n <= hours) return null;
  const then = series[n - 1 - hours];
  const now = series[n - 1];
  if (!(then > 0) || !(now > 0)) return null;
  return Math.log(now / then);
}

function hourlyVolatility(series) {
  const n = series.length;
  const window = Math.min(n - 1, 24);
  if (window < 3) return 0.01;
  let mean = 0;
  const steps = [];
  for (let i = n - window; i < n; i++) {
    const step = Math.log(series[i] / series[i - 1]);
    steps.push(step);
    mean += step;
  }
  mean /= steps.length;
  let variance = 0;
  for (const step of steps) variance += (step - mean) * (step - mean);
  const sigma = Math.sqrt(variance / steps.length);
  return Math.max(sigma, 0.0008);
}

// Volatility-scaled long-horizon momentum: a 2% move in a quiet name
// outranks a 2% move in a name that swings 2% an hour. Until 20/48 hours
// of history exist, each horizon shrinks to what is available.
function score(series) {
  const sigma = hourlyVolatility(series);
  const available = series.length - 1;
  const horizons = [
    [Math.min(20, available), 0.5],
    [Math.min(48, available), 0.5],
  ];
  let total = 0;
  let weight = 0;
  for (const [hours, w] of horizons) {
    const r = logReturn(series, hours);
    if (r === null) continue;
    total += (w * r) / (sigma * Math.sqrt(hours));
    weight += w;
  }
  if (weight === 0) return null;
  return total / weight;
}

function rankUniverse(state) {
  const ranked = [];
  for (const symbol of state.symbols.keys()) {
    const series = closes.get(symbol);
    if (series === undefined || series.length < FIRST_REVIEW) continue;
    const s = score(series);
    if (s === null) continue;
    ranked.push({ symbol, score: s, bars: series.length });
  }
  ranked.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
  return ranked;
}

function targetWeights(state) {
  const targets = new Map();
  const ranked = rankUniverse(state);
  let slot = 0;
  for (const entry of ranked) {
    if (slot >= MAX_NAMES) break;
    // Only own strength. Until 20 hours of history exist the signal is a
    // short-horizon stand-in, so size it at half weight.
    if (entry.score <= 0) continue;
    const maturity = entry.bars >= 21 ? 1 : 0.5;
    const equity = Number(state.equity);
    const brake =
      peakEquity > 0 && equity < peakEquity * (1 - DRAWDOWN_BRAKE) ? 0.5 : 1;
    targets.set(entry.symbol, RANK_WEIGHTS[slot] * maturity * brake);
    slot++;
  }
  return targets;
}

function rebalance(state) {
  const equity = Number(state.equity);
  if (!(equity > 0)) return [];
  const targets = targetWeights(state);
  const orders = [];
  const minTrade = equity * MIN_TRADE_FRACTION;

  // Sells first: trim or exit anything above its target weight, closing
  // half the gap. (Proceeds cannot fund buys in the same reply, so buys
  // below are limited to cash already held.)
  for (const [symbol, position] of state.positions) {
    const value = Number(state.value(symbol, position.qty));
    if (!(value > 0)) continue;
    const targetValue = equity * (targets.get(symbol) ?? 0);
    const excess = (value - targetValue) * STEP_FRACTION;
    if (excess < minTrade) continue;
    const sellQty =
      excess >= value * 0.999
        ? position.qty
        : (position.qty * BigInt(Math.floor(excess))) / BigInt(Math.floor(value));
    if (sellQty > 0n) {
      orders.push({ side: 'sell', symbol, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
  }

  // Buys: fill target names that are underweight, largest gap first,
  // never spending cash the account does not already hold.
  const gaps = [];
  for (const [symbol, weight] of targets) {
    const held = state.positions.get(symbol);
    const value = held === undefined ? 0 : Number(state.value(symbol, held.qty));
    const gap = (equity * weight - value) * STEP_FRACTION;
    if (gap >= minTrade) gaps.push({ symbol, gap });
  }
  gaps.sort((a, b) => b.gap - a.gap || (a.symbol < b.symbol ? -1 : 1));
  let cash = Number(state.cash);
  for (const { symbol, gap } of gaps) {
    // Leave headroom under the weight cap and the cash balance: the fill
    // is next bar's open, and a price jump must not reject the order.
    const spend = Math.min(gap, cash * 0.98, Number(state.weightRoom(symbol)) * 0.97);
    if (spend < minTrade) continue;
    orders.push({
      side: 'buy',
      symbol,
      notional_quote_units: BigInt(Math.floor(spend)),
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    });
    cash -= spend;
  }
  return orders;
}

// Checked every bar, not just at reviews: a name that has fallen 6% under
// its cost is sold outright rather than averaged into.
function stopLossOrders(state) {
  const orders = [];
  for (const [symbol, position] of state.positions) {
    const value = state.value(symbol, position.qty);
    if (position.cost > 0n && value * 100n < position.cost * BigInt(Math.round(STOP_LOSS * 100))) {
      orders.push({
        side: 'sell',
        symbol,
        qty: position.qty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    recordBars(batch);
    if (state.warmingUp) return [];
    peakEquity = Math.max(peakEquity, Number(state.equity));
    const stops = stopLossOrders(state);
    if (stops.length > 0) return stops;
    const tradableSeq = state.seq - state.warmupBars;
    if (tradableSeq < FIRST_REVIEW) return [];
    if ((tradableSeq - FIRST_REVIEW) % REBALANCE_EVERY !== 0) return [];
    return rebalance(state);
  },
});
