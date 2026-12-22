import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { landTrainQueuePath } from '../../../land-graph/train/queue.js';
import { remedy } from '../../../kit/failure-inbox/remedy.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { strict as assert } from 'node:assert';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import type { SimWorldScenario } from '../types.js';
// Existing fleet lifecycle. setsid, double-fork, sync-busy, reaper, Windows and inherited fd are N/A.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RECOVERY-TRIAGE-DESK-PROOF', title: 'RECOVERY restores service and registers durable repairs',
  async run({ universeRoot: root }) {
    const file = landTrainQueuePath(root, { NODE_ENV: 'test' });
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '1|pending\n3|pending\n');
    const lines = ['Direct landing refused', 'Gate hosts down', 'Recheck spinning', 'TMPDIR side effect', 'Batch requeued'];
    for (const [i,line] of lines.entries()) await submitFailure(line, i === 0 || i === 2 ?
      { kind: 'pr', ref: String(i + 1), head: 'a'.repeat(40) } : {}, root);
    const cells = new Set<string>(), acts: string[] = [];
    let busy = 0, peak = 0;
    await sweepFailures(root, Date.now(), {
      brain: async () => { peak = Math.max(peak, ++busy); await Bun.sleep(10); busy--; return 'P1 medium STRUCTURAL'; },
      register: (_, cell) => { assert.equal(cell.owner, 'RECOVERY'); cells.add(cell.id); },
      act: async row => { acts.push(row.door!); return row.door === 'retry-host' ? 'host ready fixture' : remedy(root, row); },
    });
    const rows = failures(root);
    assert.ok(peak > 1 && peak <= 4);
    assert.deepEqual(rows.map(r => r.verdict), ['BOTH','QUICK','BOTH','STRUCTURAL','BOTH']);
    assert.deepEqual(acts.sort(), ['queue-drop','queue-drop','retry-host','single-lane']);
    assert.equal(readFileSync(file, 'utf8').trim(), '');
    assert.equal(opsNumber('land-train.yaml#train.max_cars', root), 1);
    assert.equal(rows[1]?.status, 'closed');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    assert.equal(cells.size, 4);
    assert.deepEqual(new Set(Object.keys(readLedger({ dir }).goals)), cells);
    return { ok: true };
  },
}];
