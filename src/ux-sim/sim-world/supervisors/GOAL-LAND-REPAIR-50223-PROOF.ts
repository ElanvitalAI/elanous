import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { ledgerPath, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-50223-PROOF',
  title: 'Recovery redelivery preserves current pins and landing requires a green same-head receipt',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'recovery');
    const prior = process.env.ELANOUS_STATE_DIR;
    try {
      process.env.ELANOUS_STATE_DIR = root;
      setElanousConfigDir(root);
      resetEffectiveInstanceRoot();
      const { id } = await submitFailure('Worker stopped responding', { kind: 'loop' }, root);
      const cell = 'FU-RECOVERY-' + id;
      const sweep = () => sweepFailures(root, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
      await sweep();
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      const ledger = readLedger({ dir });
      if (!ledger.goals[cell] || ledger.goals[cell]!.status !== 'verified') return { ok: false, diff: 'initial recovery goal was not verified' };
      ledger.goals[cell]!.files = ['src/kit/failure-inbox/remedy.ts'];
      ledger.goals[cell]!.status = 'failed';
      writeJsonAtomic(ledgerPath({ dir }), ledger);
      await sweep();
      await sweep();
      const goal = readLedger({ dir }).goals[cell];
      if (goal?.status !== 'verified' || JSON.stringify(goal.files) !== '["src/kit/failure-inbox/remedy.ts"]' ||
          goal.done !== 'Investigate the reported failure, repair its cause and verify with a regression test.') {
        return { ok: false, diff: JSON.stringify(goal) };
      }
    } finally {
      resetElanousConfigDir();
      if (prior === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = prior;
      resetEffectiveInstanceRoot();
    }

    // These receipts and heads are simulated; the parent supplies the real same-head pregate.
    const head = 'b'.repeat(40), oldHead = 'a'.repeat(40);
    const pr = { number: 50223, head, base: 'main', draft: false, state: 'OPEN', title: 'Recovery pin repair',
      author: 'fixture', files: ['src/kit/failure-inbox/index.ts'] } satisfies Facts['pr'];
    const receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture', focused: ['recovery.test.ts'] };
    const facts: Facts = { pr, receipt, olderReceiptHead: null, focused: { pass: 1, fail: 0 }, hold: null, security: [], landedBefore: false };
    const red = decide({ ...facts, focused: { pass: 0, fail: 1 } }).cls;
    const conflict = decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } }).cls;
    if (red !== 'baseline-failing-focused' || conflict !== 'merge-conflict') return { ok: false, diff: JSON.stringify({ red, conflict }) };
    const world = new LandWorld(ctx.seed);
    try {
      const row = world.add({ ...pr, receiptHead: oldHead });
      await world.tick();
      if (world.lastClass(50223) !== 'stale-head' || world.merges.size) return { ok: false, diff: JSON.stringify(world.ledger()) };
      row.receiptHead = head;
      await world.tick();
      await world.tick();
      if (world.merges.get(50223) !== 1 || world.violations.length) return { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally {
      world.dispose();
    }
    ctx.recorder.event('land.repair.50223', { red, conflict, greenSameHead: true });
    return { ok: true };
  },
}];
