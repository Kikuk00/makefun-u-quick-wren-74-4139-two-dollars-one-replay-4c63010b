# STRATEGY.md — Launch-Momentum Sniper

## Design

Almost every new pump.fun coin bleeds out, but a small share runs hard in its first minutes,
and the run is visible at birth: several unrelated wallets buying within a few slots of the
CreateEvent, the creator not dumping, no single seller dominating. The bot buys only launches
with that footprint and exits fast, because the data says holding is what loses money: buying
every coin at creation and selling 300 slots later averages −4% gross, while selling 5–10
slots later averages about +2% gross. The edge is selection plus speed, not holding.

Entry (all must hold, decided within 6 slots of creation):

- At least 6 distinct non-creator buyers since creation, 4 of them in the last 10 slots.
- Creator has not sold; creator's own buy in the create slot is at most 1 SOL.
- Sellers' volume is at most 30% of buyers' volume; no single non-creator sell is more than
  30% of the real SOL reserve before it.
- Real SOL reserve between 2 and 30 SOL, so the 1%-of-reserve buy cap still allows a
  0.02–0.30 SOL buy (large enough that the 105k-lamport tx fee is a small share of the trade).

Size and exits:

- Up to 0.5 SOL per coin, one shot per coin, at most 5 positions open. No adds: the sweeps
  showed pyramiding into strength gave back most of what the first buy earned.
- Sell the whole position on +8% take-profit, −12% stop-loss, a 5% trailing stop once the
  position is up 5%, after 10 slots held, or the moment the creator sells while held.
- Cost basis is the position's cost plus tx fees paid, so exits are judged on true PnL.

## Why it should beat the baselines

House baselines on the kit's 24-hour dev window (same engine, same fees, same 2% failed-tx
rate): equal-weight buys every coin and never sells; momentum holds losers to a 20% stop with
2 SOL stakes (−9.39 SOL, 95% drawdown — it fails the 50% drawdown guardrail outright);
sniper with default settings loses −0.49 SOL because it buys launches with no buyer filter
and tiny 0.1 SOL stakes, so fees eat the edge. This bot's sweep moved the score step by
step: requiring ≥6 distinct buyers −0.49 → −0.23; a 6-slot entry window → ≈0.00; 0.5 SOL
stakes → +0.23; sell-pressure filters (sells ≤30% of buys) → +0.44 SOL with 2.3% drawdown,
144 coins, 468 fills. Every parameter was picked from the middle of a flat region of the
grid, not the single best cell, and both halves of the dev window were checked (the first
half is slightly negative, the second strongly positive — the edge is real but lumpy, which
is expected when a handful of runners carry the PnL).

## Risk controls

- **Drawdown:** max 2.3% on the dev window vs the 50% guardrail. Small stakes (≤0.5 SOL),
  at most 5 positions, fast exits, and no averaging down keep any one coin from hurting.
- **Failed transactions:** 2% of orders fail by design; the bot treats a failed buy as "never
  happened" (no position, no re-entry for that coin) and re-sends a failed sell on the next
  batch, so a failure never leaves a position unmanaged.
- **Guardrail:** every main buy is ≥0.02 SOL, so every round trip counts toward the 20-coin
  minimum. If launches dry up and the coin count lags the pace for 30 coins over the window,
  the probe system opens one 0.01 SOL probe round trip at a time on the most liquid coin
  trading (and never one whose recent flow is negative), and sells it as soon as the buy
  lands.
- **Order hygiene:** the harness only learns about orders after a batch is answered, so the
  bot tracks the mints it already bought or sold in the current reply and never orders the
  same mint twice in one batch — a second buy would bust the 1% size cap and a second sell
  would find no tokens left.
- **Determinism:** no clock, no randomness, no environment, no I/O. All iteration is over
  insertion-ordered maps fed by the batch stream, so the two graded executions agree byte
  for byte. Orders are validated by the SDK shim before sending, so a malformed order fails
  locally instead of in grading.
- **Completion:** a curve that completes is never sold into (the replay force-closes it); the
  bot simply stops tracking it.

## Gate compliance

- Reads only the run's input stream (stdin) and the repository's own shipped code; no
  network, no secrets, no reading code from elsewhere.
- Standard library only, Node 22 TypeScript, runs as-is under `node main.ts`.
- Deterministic: the only entropy source the protocol offers (the hello seed) is unused,
  because the strategy needs none.
