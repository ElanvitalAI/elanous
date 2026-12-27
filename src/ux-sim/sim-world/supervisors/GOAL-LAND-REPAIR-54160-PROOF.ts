// Simulated receipts exercise the landing decision; they are not live pregate evidence.
import { LandWorld } from '../../land-graph-world.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { simWorldScenarios as supervisor } from './GOAL-TRAIN-REVIEW-HOLD-NONSEC-FAIL-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const scenarioId = 'GOAL-LAND-REPAIR-54160-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scenarioId,
  title: 'The repaired supervisor runs and landing requires a green receipt for the current head',
  async run(ctx) {
    // A SimKit run directory can live under ~/.elanous; its test guard must not write ledgers there.
    const base = isInsideOpsRoot(tmpdir()) ? (process.platform === 'win32' ? process.cwd() : '/tmp') : tmpdir();
    if (isInsideOpsRoot(base)) return { ok: false, diff: 'No isolated temporary directory is available for the supervisor fixture' };
    const fixtureRoot = mkdtempSync(join(base, 'land-repair-54160-supervisor-'));
    let proof;
    try { proof = await supervisor[0]!.run({ ...ctx, universeRoot: fixtureRoot }); }
    finally { rmSync(fixtureRoot, { recursive: true, force: true }); }
    if (!proof.ok) return proof;

    const world = new LandWorld(ctx.seed);
    try {
      const oldHead = 'f78cba2dc1ed8f86773bad881d585a7b5ace485f';
      const pr = world.add({ number: 54160, head: 'a'.repeat(40), receiptHead: oldHead,
        files: ['src/ux-sim/sim-world/supervisors/GOAL-TRAIN-REVIEW-HOLD-NONSEC-FAIL-PROOF.ts'] });
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size) return { ok: false, diff: `stale receipt: ${stale}` };

      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size) return { ok: false, diff: `red receipt: ${red}` };

      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size) return { ok: false, diff: `merge conflict: ${conflict}` };

      delete world.hooks.landResult;
      pr.head = 'b'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size)
        return { ok: false, diff: 'Changed head accepted the previous receipt' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.54160', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && !world.violations.length ? { ok: true }
        : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
