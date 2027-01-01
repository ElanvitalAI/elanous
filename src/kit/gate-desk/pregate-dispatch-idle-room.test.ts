import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { replay } from '../../ux-sim/sim-world/supervisors/goal-pregate-dispatch-idle-room-proof.js';
import { runSimWorldPackInProcess } from '../../ux-sim/sim-world/kernel.js';

test('supervisors proof runs the desk tick with free and TSC-limited room', async () => {
  const universeRoot = mkdtempSync(join('/tmp', 'desk-proof-'));
  try {
    const packRoot = join(import.meta.dir, '../../ux-sim/worlds');
    const only = 'GOAL-PREGATE-DISPATCH-IDLE-ROOM-PROOF';
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 1, engine: 'graph', runDir: universeRoot,
      expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(result.rows.map(r => [r.actual, r.verdict, r.diffFirstLine])).toEqual([['pass', 'pass', null]]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('the tick respects the remaining lane budget and explains every hold', async () => {
  const root = mkdtempSync(join('/tmp', 'desk-cap-'));
  try {
    const r = await replay(root, 21, 6);
    expect(r.launched).toHaveLength(2);
    expect(r.queued).toHaveLength(8);
    expect(r.waiting.map(w => w.key).sort()).toEqual(r.queued);
    expect(r.waiting.every(w => w.code === 'lane cap' && w.laneCap?.lane === 'pregate' && w.laneCap.cap === 6 && w.laneCap.occupiedSlots === 6 && w.laneCap.remainingBudget === 0 && w.laneCap.requiredSlots === 1 && w.why === 'lane cap (lane=pregate; cap=6; occupied slots=6; remaining budget=0; required slots=1)')).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
