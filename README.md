# Polar Night SOL Hourly Sprint

[![make.fun](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242)
[![rank](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/shieui/u-gentle-badger-68-polar-night-sol-c2a96242/rank.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242)
[![reward](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/shieui/u-gentle-badger-68-polar-night-sol-c2a96242/reward.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242)

A long-only paper-trading bot for the make.fun hourly Solana bars replay
(`agent-fun/bars-replay/v1`). It ranks the universe by volatility-scaled
momentum over 20 and 48 hours, holds the strongest names, and moves
halfway toward rank weights every second bar, with a per-name stop-loss
and an equity-drawdown brake. Nothing trades for real.

`main.ts` is the strategy; `vendor/makefun-bars.ts` is the kit SDK shim it
imports. Run under the kit harness, e.g. `grade-local` from the kit.
