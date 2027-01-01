import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';
import { repairEntryInput } from './main-repair-named-fixture.js';
import { simWorldScenarios as existing } from './main-repair-names-the-change.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-DFBA2AD2-934E-40E4-8805-F65F68B34F04-C2',
  title: 'Independent inputs reach repair-goal creation',
  async run(ctx) {
    const changed = repairEntryInput(join(ctx.universeRoot, 'changed-input'), 'changed');
    const none = repairEntryInput(join(ctx.universeRoot, 'none-input'), 'none-found');
    const history = (input: typeof changed) => gitAt(input.repository.cwd)(['log', '--format=%s', input.repository.main, '--', 'product.ts']);
    const a = history(changed), b = history(none);
    const old = await existing[0]!.run(ctx);
    const ok = a.status === 0 && a.stdout.includes('Intentional change (#42)') && b.status === 0 && !/\(#\d+\)/.test(b.stdout)
      && changed.failure === 'product.test.ts > number' && none.failure === 'product.test.ts > number'
      && Object.keys(readLedger({ dir: changed.ledger }).goals).length === 0 && Object.keys(readLedger({ dir: none.ledger }).goals).length === 0
      && changed.repository.refuse('Behaviour changed by: #42 — product.ts — export const number = 2;') === null
      && none.repository.refuse('Behaviour changed by: none found') === null && old.ok;
    return ok ? { ok: true } : { ok: false, reason: 'independent repair inputs or existing scene failed', diff: JSON.stringify({ a, b, old }) };
  },
}];
