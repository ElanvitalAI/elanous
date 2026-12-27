import { existsSync, mkdirSync } from 'node:fs';
import { buttonData } from '../../../hq/dr-bot-poller.js';
import { world, dr, msg, btn, poll, menu, cards, starts, lastSay, restart } from './GOAL-DR-PHONE-TRIGGER-PROOF.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx.universeRoot, false);
  await poll(w, msg(w, '/hq_move'));
  const m = menu(w);
  mkdirSync(dr(w, w.deps.c.dp.files.doorLedger));
  const result = await poll(w, btn(w, buttonData(m, 'r'), m.messageId!));
  const notice = lastSay(w);
  restart(w);
  const again = await poll(w, btn(w, buttonData(m, 'r'), m.messageId!));
  if (!existsSync(dr(w, w.deps.c.dp.files.request)) || cards(w) !== 1 || starts(w) !== 0 || menu(w).used !== 'real' || result[0] !== 'request-uncertain' || !notice.includes('card') || !notice.includes('ledger') || notice.includes('not recorded') || again[0] !== 'refused:used:real') return { ok: false, diff: 'unexpected product behaviour', reason: JSON.stringify({ result, notice, again, cards: cards(w), used: menu(w).used }) };
  return { ok: true };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'COREFIX-48061-2', title: 'Sent card survives ledger failure without duplicate retry', run }];
