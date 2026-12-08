import { join } from 'node:path';
import { exchange } from './telegram-op-room-in-product.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function run(ctx: SimWorldScenarioContext, replay: boolean) {
  const root = join(ctx.universeRoot, 'telegram');
  const first = await exchange(root, ctx.seed);
  ctx.recorder.event('telegram.update', { replay: false, received: first.received, mail: first.mail.length });
  if (first.received.length !== 3 || first.mail.length !== 1) {
    return { ok: false as const, diff: `Expected three bot updates and one OP mail; got ${first.received.length} updates and ${first.mail.length} mails.` };
  }
  if (replay) {
    const second = await exchange(root, ctx.seed);
    ctx.recorder.event('telegram.update', { replay: true, received: second.received, mail: second.mail.length });
    if (second.received.length !== 3 || second.mail.length !== 1) {
      return { ok: false as const, diff: `Expected replay to retain one OP mail; got ${second.mail.length}.` };
    }
  }
  return { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'TELEGRAM-OP-ROOM-IN-PRODUCT-CORE', title: 'OP room update reaches OP mail', run: ctx => run(ctx, false) },
  { id: 'TELEGRAM-OP-ROOM-IN-PRODUCT-EDGE', title: 'Replayed update does not duplicate OP mail', run: ctx => run(ctx, true) },
];
