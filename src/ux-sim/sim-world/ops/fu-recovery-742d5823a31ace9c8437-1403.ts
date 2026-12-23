import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, foldSameCause, recordFailure } from '../../../kit/failure-inbox/index.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import type { SimWorldScenario } from '../types.js';

const line = 'Body hand-tab: stalled';
const older = '22CC323212F810CEADF1-1334';
const later = '742D5823A31ACE9C8437-1403';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-742D5823A31ACE9C8437-1403',
  title: 'A second stalled hand-tab is the same cause, and a split pair folds into the older repair',
  async run({ universeRoot, recorder }) {
    const first = recordFailure(line, { kind: 'loop', ref: 'worker:worker-pa', by: 'RUN-DOCTOR' }, universeRoot, 1_000);
    const again = recordFailure(line, { kind: 'loop', ref: 'worker:worker-p742d5823', by: 'RUN-DOCTOR' }, universeRoot, 2_000);
    assert.equal(again, first);
    assert.equal(failures(universeRoot).find(r => r.id === first)?.count, 2);
    assert.equal(failures(universeRoot).find(r => r.id === first)?.ref, 'worker:worker-pa');

    const row = (id: string, ref: string, at: number) => JSON.stringify({
      id, kind: 'loop', ref, by: 'RUN-DOCTOR', line, evidence: ref, count: 1, submitted: at, status: 'routed',
      goalId: 'FU-RECOVERY-' + id,
    });
    writeFileSync(join(universeRoot, 'failure-inbox.jsonl'), [
      row(older, 'worker:worker-p22cc', 1_000),
      row(later, 'worker:worker-p742d5823', 2_000),
      '',
    ].join('\n'));
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', universeRoot);
    mkdirSync(dir, { recursive: true });
    const goal = (id: string) => ({
      id: 'FU-RECOVERY-' + id, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0',
      title: 'RECOVERY loop failure', done: 'repair the stalled hand-tab',
      route: 'goal', why: 'failure-inbox ' + id, status: 'verified',
      at: '2026-12-22T01:00:00.000Z', attempts: 0, triedHosts: [],
    });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
      goals: { ['FU-RECOVERY-' + older]: goal(older), ['FU-RECOVERY-' + later]: goal(later) },
      batches: {}, pregates: {},
    }));
    // 7f8bd68947: foldSameCause returns FoldReport ({ folded, refused, left }) instead of string[].
    assert.deepEqual(foldSameCause(universeRoot, 3_000, 8), { folded: [later], refused: 0, left: 0 });
    const rows = failures(universeRoot);
    assert.equal(rows.find(r => r.id === older)?.closed, undefined);
    assert.equal(rows.find(r => r.id === later)?.proof, 'merged-into ' + older);
    assert.equal(rows.find(r => r.id === later)?.closed, 3_000);
    recorder.event('stalled-hand-folded', { kept: older, folded: later });
    return { ok: true };
  },
}];
