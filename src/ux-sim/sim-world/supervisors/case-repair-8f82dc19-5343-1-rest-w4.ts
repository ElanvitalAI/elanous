import assert from 'node:assert/strict';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { run } from '../fleet/GOAL-CUT-BODY-GOES-ON-PROOF.js';
import { simWorldScenarios as original } from './case-repair-8f82dc19-5343-1-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-8F82DC19-5343-1-REST-W4',
  title: 'Repair reports retain each specific termination reason',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'w4');
    const result = await run(root, ['agent exited with code 1: max turns', 'continue cap 3 spent', 'wallclock-cap']);
    const rows = failures(root).filter(row => row.ref === 'CUT-CELL');
    assert.equal(rows.length, 1, 'one repair report');
    assert.match(rows[0]!.line, /turn or time limit: agent exited with code 1: max turns \(agy on worker-a, saved [0-9a-f]{12}\)/, 'first specific reason must reach the repair report');
    assert.match(rows[0]!.line, /turn or time limit: continue cap 3 spent \(claude on worker-a, saved [0-9a-f]{12}\)/, 'second specific reason must reach the repair report');
    assert.match(rows[0]!.line, /turn or time limit: wallclock-cap \(zai on worker-a, saved [0-9a-f]{12}\)/, 'third specific reason must reach the repair report');
    assert.deepEqual(result.files, ['part-0.ts', 'part-1.ts', 'part-2.ts'], 'previous bodies work is preserved');
    assert.equal(result.repairs, 1, 'only one repair is produced');
    await original[0]!.run(ctx);
    ctx.recorder.event('specific-reasons-preserved', { reports: rows.length, repairs: result.repairs });
    return { ok: true };
  },
}];
