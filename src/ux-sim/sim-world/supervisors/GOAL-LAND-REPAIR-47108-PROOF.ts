// Synthetic receipts exercise the landing tick; they are not live pregate evidence.
import { join } from 'node:path';
import { bindingOf } from '../../../land-graph/pr-binding.js';
import { previousCellIds } from '../../../release-loop/feature-store.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as renameScenes } from './goal-checklist-cell-id-rename-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47108-PROOF',
  title: 'Checklist rename and historical PR binding survive the merge; landing requires the current green receipt',
  async run(ctx) {
    const rename = renameScenes.find(scene => scene.id === 'GOAL-CHECKLIST-CELL-ID-RENAME-PROOF');
    if (!rename) return simWorldFailure('missing rename scenario', 'The real checklist rename entry point must remain registered');
    const outcome = await rename.run(ctx);
    if (!outcome.ok) return outcome;

    // The rename scene creates the ledger through the real CLI; read the historical alias from it.
    const aliases = previousCellIds('ANON-CELL-01', join(ctx.universeRoot, 'state'));
    if (JSON.stringify(aliases) !== JSON.stringify(['FICTIONAL-CUST-CELL']))
      return simWorldFailure(JSON.stringify(aliases), 'The renamed identity must retain its historical ID');
    const binding = bindingOf(47108, { title: 'FICTIONAL-CUST-CELL fix', body: 'Cell: FICTIONAL-CUST-CELL', headRef: 'fix/fictional-cust-cell' }, {
      cells: [{ id: 'ANON-CELL-01' }, { id: 'UNRELATED-CELL' }],
      trail: id => id === 'ANON-CELL-01' ? { previousIds: aliases, writes: [], claimants: [], writers: [] } : undefined,
    });
    if (!binding || !binding.declared.includes('ANON-CELL-01') || binding.declared.includes('UNRELATED-CELL'))
      return simWorldFailure(JSON.stringify(binding), 'Historical PR declarations must bind only to the renamed cell');

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 47108, head: 'b'.repeat(40), receiptHead: 'a'.repeat(40),
        files: ['src/cli/release-cli.ts', 'src/release-loop/feature-store.ts'] });
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0)
        return simWorldFailure(JSON.stringify(world.ledger()), 'A stale receipt must not land');
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      if (world.lastClass(pr.number) !== 'baseline-failing-focused' || world.merges.size !== 0)
        return simWorldFailure(JSON.stringify(world.ledger()), 'A red focused receipt must not land');
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      if (world.lastClass(pr.number) !== 'merge-conflict' || world.merges.size !== 0)
        return simWorldFailure(JSON.stringify(world.ledger()), 'A conflicting merge must not land');
      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0)
        return simWorldFailure(JSON.stringify(world.ledger()), 'The repaired head needs its own receipt');
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.47108', { merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0
        ? { ok: true } : simWorldFailure(JSON.stringify(world.ledger()), 'The same-head green receipt must land once');
    } finally { world.dispose(); }
  },
}];
