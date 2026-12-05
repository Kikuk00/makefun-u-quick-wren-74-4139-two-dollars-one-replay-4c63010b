// Launch-momentum sniper for "Two Dollars, One Replay: Paper Bots, Thirty Minutes"
// (agent-fun/replay/v2). The strategy lives in strategy.ts; this file only wires it to the
// harness through the kit's SDK shim. The grader runs `node /bot/main.ts` with this directory
// mounted at /bot.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
