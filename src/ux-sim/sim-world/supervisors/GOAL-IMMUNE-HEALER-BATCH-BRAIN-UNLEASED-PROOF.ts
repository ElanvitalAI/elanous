import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { runDrill } from '../../../kit/chaos-drill/executor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-HEALER-BATCH-BRAIN-UNLEASED-PROOF',
  title: 'Missing batch brain lease recovers through live supply; exhausted supply stays refused',
  async run(ctx) {
    const catalog = loadChaosCatalog();
    const once = { ...catalog, policy: { ...catalog.policy, reinject: false } };
    const now = new Date('2026-12-21T00:00:00Z');
    const repaired = await runDrill(once, 'doctor.batch-brain-unleased', { universe: 'sim', root: ctx.universeRoot, now });
    ctx.recorder.event('immune.batch-brain', { ...repaired });
    if (repaired.verdict !== 'PASS' || !repaired.memoryUpdated) return { ok: false, reason: 'No verified replacement brain receipt', diff: JSON.stringify(repaired) };
    const rows = readFileSync(join(ctx.universeRoot, 'immune', 'batch-brain.jsonl'), 'utf8').trim().split('\n');
    const receipt = JSON.parse(rows[0]!);
    if (rows.length !== 1 || !receipt.receipt || receipt.attempts.filter((a: { ok: boolean }) => a.ok).length !== 1) {
      return { ok: false, reason: 'Expected exactly one supplied brain', diff: JSON.stringify(rows) };
    }
    const refused = await runDrill(once, 'doctor.batch-brain-unleased', {
      universe: 'sim', root: join(ctx.universeRoot, 'exhausted'), now, overrides: { exhausted: true },
    });
    ctx.recorder.event('immune.batch-brain-exhausted', { ...refused });
    return refused.verdict === 'FAIL' && refused.reason === 'detected-not-healed' && !refused.memoryUpdated
      ? { ok: true } : { ok: false, reason: 'Exhausted supply was falsely healed', diff: JSON.stringify(refused) };
  },
}];
