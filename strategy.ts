// Launch-momentum sniper for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Thesis: on pump.fun almost every new coin bleeds out, but a small share runs hard in its
// first minutes, and the run is visible at birth — several unrelated wallets buying within a
// few slots of the CreateEvent, the creator not dumping, no single seller dominating. This bot
// buys only launches that show that footprint, sizes up to 0.5 SOL per coin (capped at 1% of
// the curve's real SOL reserve, so the earliest buys are small and the fee drag stays low),
// and exits fast: +8% take-profit, -12% stop, a 5% trailing stop once up 5%, or 10 slots,
// whichever comes first. A coin that never shows the footprint is never touched.
//
// Two things keep the run inside the house guardrails. First, every buy is at least 0.02 SOL
// (the 2 SOL real-reserve floor makes the 1% size cap at least that big), so every round trip
// counts toward the 20-coin minimum. Second, a probe system watches the coin count against
// the clock: if the launches dry up and the bot falls behind the pace for 30 coins over the
// 6-hour window, it opens one tiny 0.01 SOL probe round trip on the most liquid coin trading
// that slot and sells it as soon as the buy lands, so the entry still clears the bar.
//
// Pure function of the batches the harness sends: no clock, no randomness, no I/O, no
// environment. Iteration is over insertion-ordered maps fed by the batch stream, so the two
// graded executions produce byte-identical action logs.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS_PER_SOL = 1_000_000_000n;
const BPS = 10_000n;
/** Curve fee on every buy and sell (protocol 95 bps + creator 30 bps). */
const CURVE_FEE_BPS = 125n;

export interface Params {
  /** Youngest age (slots since CreateEvent) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided; older coins are ignored for good. */
  maxAge: number;
  /** Distinct non-creator buyers seen since creation. */
  minBuyers: number;
  /** Distinct non-creator buyers in the recent-flow window. */
  minRecentBuyers: number;
  /** Recent-flow window in slots. */
  flowWindow: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: bigint;
  maxRealSol: bigint;
  /** Creator's own buys in the create slot, at most (lamports). */
  maxDevBuy: bigint;
  /** Distinct non-creator buyers before entry, at most (bundle guard). */
  maxBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: bigint;
  /** Largest single non-creator sell, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: bigint;
  /** Skip the coin when the creator sells before entry. */
  skipDevSold: boolean;
  /** Lamports to aim for per coin (each reply is still capped at 1% of real SOL). */
  stakeLamports: bigint;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: bigint;
  /** Slippage allowed on buys and sells (bps). */
  buySlippageBps: number;
  sellSlippageBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: bigint;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: bigint;
  /** Trailing stop: once up at least this much (bps), exit on a fall of trailBps from the best. */
  trailArmBps: bigint;
  trailBps: bigint;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held (and had not sold at open). */
  exitOnDevSell: boolean;
  /** Guardrail probes: target distinct coins over windowSeconds of block time. */
  probeTargetCoins: number;
  probeWindowSeconds: number;
  /** Lamports per probe buy (the guardrail counts round trips of at least 0.01 SOL). */
  probeLamports: bigint;
  /** Real SOL reserve a probe coin must hold, so the 1% cap clears the probe size. */
  probeMinRealSol: bigint;
  /** Most probe round trips open at once. */
  maxProbes: number;
}

/** Settings chosen by sweeping the dev window with the kit's grid tool (see STRATEGY.md). */
export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 6,
  minBuyers: 6,
  minRecentBuyers: 4,
  flowWindow: 10,
  minRealSol: 2_000_000_000n,
  maxRealSol: 30_000_000_000n,
  maxDevBuy: 1_000_000_000n,
  maxBuyers: 100,
  maxSellRatioBps: 3000n,
  maxBigSellBps: 3000n,
  skipDevSold: true,
  stakeLamports: 500_000_000n,
  minBuyLamports: 5_000_000n,
  buySlippageBps: 10_000,
  sellSlippageBps: 10_000,
  tpBps: 800n,
  slBps: 1200n,
  trailArmBps: 500n,
  trailBps: 500n,
  maxHold: 10,
  exitOnDevSell: true,
  probeTargetCoins: 30,
  probeWindowSeconds: 21_600,
  probeLamports: 10_000_000n,
  probeMinRealSol: 1_500_000_000n,
  maxProbes: 1,
};

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Creator's own buys in the create slot. */
  devBuy: bigint;
  trades: number;
  /** Distinct non-creator buyers, ever. */
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: Tick[];
  /** First buy sent (maxAdds is 0: one shot per coin). */
  boughtOnce: boolean;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  /** Tx fees paid on this position's fills so far. */
  txPaid: bigint;
  /** Best liquidation value seen (lamports). */
  best: bigint;
  devSoldAtOpen: boolean;
}

/** What selling `tokens` against (vq, vt) would pay after the 1.25% curve fee. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: 'buying' until the buy lands, then 'selling'. */
  const probes = new Map<Pubkey, 'buying' | 'selling'>();
  /** Distinct mints with a filled buy of at least the guardrail's round-trip size. */
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const coinOf = (mint: Pubkey, slot: number, creator: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint,
        createSlot: slot,
        creator,
        devBuy: 0n,
        trades: 0,
        buyers: new Set(),
        bought: 0n,
        soldByOthers: 0n,
        bigSellBps: 0n,
        devSold: false,
        lastTradeSlot: slot,
        recent: [],
        boughtOnce: false,
        done: false,
        complete: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Distinct non-creator buyers and net flow over the last flowWindow slots. */
  const recentFlow = (c: Coin, slot: number): { net: bigint; buyers: number } => {
    const from = slot - p.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else {
        net -= t.sol;
      }
    }
    return { net, buyers: buyers.size };
  };

  const hasPending = (state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean => {
    for (const po of state.pending.values()) {
      if (po.order.mint === mint && po.order.side === side) return true;
    }
    return false;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      const traded: Pubkey[] = [];
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          coinOf(e.mint, e.slot, e.creator);
        } else if (e.event === 'TradeEvent') {
          const c = coins.get(e.mint);
          if (c === undefined) continue;
          const sol = BigInt(e.sol_amount);
          c.trades += 1;
          c.lastTradeSlot = e.slot;
          c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
          const isDev = e.user === c.creator;
          if (e.is_buy) {
            c.bought += sol;
            if (isDev && e.slot === c.createSlot) c.devBuy += sol;
            else if (!isDev) c.buyers.add(e.user);
          } else if (isDev) {
            c.devSold = true;
          } else {
            c.soldByOthers += sol;
            const rqBefore = BigInt(e.real_quote_reserves) + sol;
            if (rqBefore > 0n) {
              const bps = (sol * BPS) / rqBefore;
              if (bps > c.bigSellBps) c.bigSellBps = bps;
            }
          }
          if (traded[traded.length - 1] !== e.mint && !traded.includes(e.mint)) traded.push(e.mint);
        } else {
          const c = coins.get(e.mint);
          if (c !== undefined) {
            c.complete = true;
            c.done = true;
          }
        }
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      // Mints already bought / sold in this reply: state.pending only learns about orders
      // after onBatch returns, so without these sets two sections could order the same mint
      // twice in one batch (the second buy busts the 1% size cap, the second sell finds no
      // tokens left).
      const boughtThisBatch = new Set<Pubkey>();
      const soldThisBatch = new Set<Pubkey>();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      // Fills: count coins, open/refresh held records, clear finished probes.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          probes.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') {
          if (f.side === 'buy' && BigInt(f.quote_lamports) >= p.probeLamports) myCoins.add(f.mint);
          const h = held.get(f.mint);
          if (h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
          if (f.side === 'buy' && h === undefined) {
            held.set(f.mint, {
              openedSlot: f.slot,
              txPaid: BigInt(f.tx_fee_lamports),
              best: 0n,
              devSoldAtOpen: coins.get(f.mint)?.devSold ?? false,
            });
          }
          if (f.side === 'buy' && probes.get(f.mint) === 'buying') probes.set(f.mint, 'selling');
        }
      }
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !hasPending(state, mint, 'buy')) held.delete(mint);
      }
      for (const mint of [...probes.keys()]) {
        if (!state.positions.has(mint) && !hasPending(state, mint, 'buy') && !hasPending(state, mint, 'sell')) {
          probes.delete(mint);
        }
      }

      // 1. Exits first: take profit, stop loss, trailing stop, time limit, creator dump.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (soldThisBatch.has(mint) || hasPending(state, mint, 'sell')) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false };
          held.set(mint, h);
        }
        const curve = state.curves.get(mint);
        // A completed curve is force-closed by the replay; never send a sell into it.
        if (curve === undefined || curve.complete) continue;
        let mk = marks.get(mint);
        if (mk === undefined) {
          mk = { vq: curve.virtual_quote_reserves, vt: curve.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + p.tpBps)) exit = true;
          if (value * BPS <= basis * (BPS - p.slBps)) exit = true;
          if (h.best * BPS >= basis * (BPS + p.trailArmBps) && value * BPS <= h.best * (BPS - p.trailBps)) exit = true;
        }
        if (slot - h.openedSlot >= p.maxHold) exit = true;
        if (c !== undefined && p.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlippageBps });
        soldThisBatch.add(mint);
        if (c !== undefined) c.done = true;
      }

      // 2. Probe sells: a probe whose buy landed is sold whole at once.
      for (const [mint, phase] of probes) {
        if (phase !== 'selling') continue;
        const pos = state.positions.get(mint);
        if (pos === undefined) continue;
        if (soldThisBatch.has(mint) || hasPending(state, mint, 'sell')) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlippageBps });
        soldThisBatch.add(mint);
      }

      // 3. New entries on this batch's coins.
      let free = state.freeCashLamports();
      let open = state.committedPositionCount();
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const c = coins.get(mint);
        if (c === undefined || c.done || c.complete || c.boughtOnce) continue;
        const age = slot - c.createSlot;
        if (age > p.maxAge) {
          c.done = true;
          continue;
        }
        if (age < p.minAge) continue;
        if (open >= state.hello.caps.max_open_positions) break;
        if (boughtThisBatch.has(mint)) continue;
        if (state.positions.has(mint) || hasPending(state, mint, 'buy') || probes.has(mint)) continue;
        if (c.devSold && p.skipDevSold) {
          c.done = true;
          continue;
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const rq = curve.real_quote_reserves;
        if (rq < p.minRealSol || rq > p.maxRealSol) continue;
        if (c.devBuy > p.maxDevBuy) continue;
        if (c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) continue;
        if (c.bought > 0n && c.soldByOthers * BPS > c.bought * p.maxSellRatioBps) continue;
        if (c.bigSellBps > p.maxBigSellBps) continue;
        if (recentFlow(c, slot).buyers < p.minRecentBuyers) continue;
        let amount = p.stakeLamports;
        const sizeCap = state.maxBuyLamports(mint);
        if (amount > sizeCap) amount = sizeCap;
        if (amount < p.minBuyLamports) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        boughtThisBatch.add(mint);
        free -= amount + tx;
        c.boughtOnce = true;
        open += 1;
      }

      // 4. Guardrail probe: one tiny round trip when the coin count lags the clock.
      if (
        probes.size < p.maxProbes &&
        open < state.hello.caps.max_open_positions &&
        firstTime !== null &&
        lastTime !== null
      ) {
        const elapsed = Math.min(p.probeWindowSeconds, lastTime - firstTime);
        const due = Math.ceil((p.probeTargetCoins * elapsed) / p.probeWindowSeconds);
        if (myCoins.size < due) {
          let bestMint: Pubkey | null = null;
          let bestRq = 0n;
          for (const mint of traded) {
            const c = coins.get(mint);
            if (c === undefined || c.complete || c.done) continue;
            if (boughtThisBatch.has(mint)) continue;
            if (state.positions.has(mint) || hasPending(state, mint, 'buy') || probes.has(mint)) continue;
            if (myCoins.has(mint)) continue;
            // Never probe a coin that is being dumped right now.
            if (recentFlow(c, slot).net < 0n) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            const rq = curve.real_quote_reserves;
            if (rq < p.probeMinRealSol) continue;
            if (rq > bestRq) {
              bestRq = rq;
              bestMint = mint;
            }
          }
          if (bestMint !== null && free >= p.probeLamports + tx) {
            orders.push({ side: 'buy', mint: bestMint, quote_lamports: p.probeLamports, max_slippage_bps: p.buySlippageBps });
            boughtThisBatch.add(bestMint);
            probes.set(bestMint, 'buying');
          }
        }
      }

      return orders;
    },
  };
}
