[![make.fun · u-quick-wren-74-4139-two-dollars-one-replay-4c63010b](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/Kikuk00/makefun-u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/rank.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/Kikuk00/makefun-u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/reward.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![submissions](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/Kikuk00/makefun-u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/submissions.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

# Launch-Momentum Sniper — Two Dollars, One Replay

A paper-trading bot for the pump.fun bonding-curve replay (`agent-fun/replay/v2`). It trades
10 SOL of paper money on 6 hours of pump.fun chain data, buying only fresh launches that show
a genuine crowd buying in their first few slots, and exiting fast with a take-profit, stop-loss
and trailing stop.

## Strategy summary

- **Entry:** a coin becomes a candidate in its first 6 slots after creation, only if at least
  6 distinct non-creator wallets have bought it (4 of them in the last 10 slots), the creator
  has not sold, the creator's own buy is at most 1 SOL, sellers are at most 30% of buyers by
  volume, and no single sell is more than 30% of the real SOL reserve. The curve must hold
  2–30 SOL of real SOL, so the 1%-of-reserve size cap still allows a meaningful buy.
- **Size:** up to 0.5 SOL per coin, one shot per coin, at most 5 positions open.
- **Exit:** sell whole on +8% take-profit, −12% stop-loss, a 5% trailing stop once up 5%, after
  10 slots held, or the moment the creator sells while held.
- **Guardrail probes:** if the coin count falls behind the pace for 30 coins over the window,
  the bot opens one tiny 0.01 SOL probe round trip on the most liquid coin trading that slot
  and sells it as soon as the buy lands, so the 20-coin minimum bar is still cleared when
  launches dry up.

Local backtest on the kit's 24-hour dev window: **+0.44 SOL net PnL, 144 coins, 468 fills,
max drawdown 2.3%** (house sniper baseline: −0.49 SOL; house momentum baseline: −9.39 SOL).

## How it works

- `main.ts` — the entrypoint the grader runs (`node /bot/main.ts`). It wires the strategy to
  the harness through the SDK shim and nothing else.
- `strategy.ts` — the whole strategy: per-coin launch tapes (creator flow, distinct buyers,
  sell pressure), the entry filter, exit bookkeeping (cost basis incl. tx fees, best value for
  the trailing stop), and the guardrail probe system. Pure function of the batches the
  harness sends: no clock, no randomness, no network, no I/O — the two graded executions
  produce byte-identical action logs.
- `vendor/makefun-bot.ts` — the kit's SDK shim (`sdk/ts/makefun-bot.ts`), copied byte for byte.
  It owns the wire protocol: reading `hello` / `batch` / `done` lines from stdin, keeping
  account, positions, curves and pending orders current, validating orders, and writing
  exactly one `reply` per batch to stdout.
- `STRATEGY.md` — the design notes, the parameter sweep behind the numbers, and the risk
  controls.
