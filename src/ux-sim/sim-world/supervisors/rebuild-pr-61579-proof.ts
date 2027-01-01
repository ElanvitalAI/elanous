import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { run } from '../fleet/GOAL-CUT-BODY-GOES-ON-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-61579-PROOF',
  title: 'Saved cuts retain their individual reasons and work',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'cuts');
    const priorId = recordFailure('Previously delivered repair piece', { ref: 'EARLIER-CELL', by: 'sim' }, root, Date.parse('2026-12-21T00:00:00Z'));
    const prior = failures(root).find(row => row.id === priorId);
    assert.ok(prior);
    const ends = ['agent exited with code 1: max turns', 'stopped: goal timeout: wallclock-cap: 90 min', 'agent exited with code 1: max turns'];
    const result = await run(root, ends);
    const rows = failures(root).filter(row => row.ref === 'CUT-CELL');
    assert.equal(rows.length, 1);
    assert.equal(result.repairs, 1);
    assert.deepEqual(result.placed, [2, 3, 3]);
    assert.deepEqual(result.files, ['part-0.ts', 'part-1.ts', 'part-2.ts']);
    assert.equal(new Set(result.goal.cuts?.map(c => c.head)).size, 3);
    const entries = rows[0]!.line.split(' · ');
    for (let i = 0; i < 3; i++) {
      const cut = result.goal.cuts![i]!;
      assert.ok(entries[i]!.includes(`turn or time limit: ${ends[i]} (${cut.brain} on ${cut.host}, saved ${cut.head.slice(0, 12)})`));
      if (i < 2) assert.ok(result.bodies[i + 1]!.text.includes(cut.head));
    }
    assert.equal(readFileSync(join(root, 'body-2', 'part-0.ts'), 'utf8'), 'export const part = 0;\n');
    assert.deepEqual(failures(root).find(row => row.id === priorId), prior);

    const legacyRoot = join(ctx.universeRoot, 'legacy');
    await run(legacyRoot, ends.slice(0, 2), 'capsule', 'capsule', {
      cuts: [{ cut: 'tool limit', brain: 'old-brain', host: 'old-host', head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }],
    });
    const legacy = failures(legacyRoot).filter(row => row.ref === 'CUT-CELL');
    assert.equal(legacy.length, 1);
    assert.ok(legacy[0]!.line.includes('tool limit (old-brain on old-host, saved aaaaaaaaaaaa)'));
    return { ok: true };
  },
}];
