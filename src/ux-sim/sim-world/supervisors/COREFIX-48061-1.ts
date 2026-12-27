import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { world, dr, tick, starts, rows } from './GOAL-DR-PHONE-TRIGGER-PROOF.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx.universeRoot, false);
  for (const input of ['{}', '[]', '{\"id\":42}', '{torn']) {
    const path = dr(w, w.deps.c.dp.files.request);
    writeFileSync(path, input);
    const rc = await tick(w);
    const row = rows(w, w.deps.c.dp.files.doorLedger).at(-1);
    if (rc !== 1 || starts(w) !== 0 || existsSync(path) || row?.action !== 'request-unreadable' || typeof row.setAside !== 'string' || readFileSync(dr(w, row.setAside), 'utf8') !== input || !w.sent.at(-1)?.includes('unreadable')) return { ok: false, diff: 'unexpected product behaviour', reason: `invalid request accepted: ${input} rc=${rc}` };
  }
  return { ok: true };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'COREFIX-48061-1', title: 'Invalid requests fail closed', run }];
