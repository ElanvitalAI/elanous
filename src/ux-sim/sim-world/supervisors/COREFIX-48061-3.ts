import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { world, dr, tick, starts } from './GOAL-DR-PHONE-TRIGGER-PROOF.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx.universeRoot, false);
  for (const input of ['{first', '{second']) {
    writeFileSync(dr(w, w.deps.c.dp.files.request), input);
    if (await tick(w) !== 1) return { ok: false, diff: 'unexpected product behaviour', reason: 'unreadable request accepted' };
  }
  const files = readdirSync(dr(w)).filter((name) => name.startsWith('failover-request.unreadable-'));
  const contents = files.map((name) => readFileSync(dr(w, name), 'utf8')).sort();
  return JSON.stringify(contents) === JSON.stringify(['{first', '{second']) && starts(w) === 0 ? { ok: true } : { ok: false, diff: 'unexpected product behaviour', reason: JSON.stringify({ files, contents }) };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'COREFIX-48061-3', title: 'Quarantines preserve both requests in one second', run }];
