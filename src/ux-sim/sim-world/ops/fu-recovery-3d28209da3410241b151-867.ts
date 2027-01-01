// FU-RECOVERY-3D28209DA3410241B151-867 — Route body capsule lost failures to RUN-DOCTOR without creating a RECOVERY cell
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeFailure, failures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { runBodyCaptains } from '../../../kit/immune/body-captains.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-3D28209DA3410241B151-867',
  title: 'Route body capsule lost failures to RUN-DOCTOR without creating a RECOVERY cell',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.parse('2026-12-22T00:00:00Z');
    const conductorDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    mkdirSync(conductorDir, { recursive: true });
    writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({
      goals: {},
      batches: {
        'batch-lost-1': {
          id: 'batch-lost-1', host: 'spot-1', goals: ['CELL-1'],
          at: new Date(now - 60_000).toISOString(), lostAt: new Date(now).toISOString(),
          state: 'lost', executionPath: 'capsule',
        },
      },
      pregates: {},
    }));
    const captains = runBodyCaptains({ stateRoot: root, now: new Date(now), census: null });
    const capsuleRow = captains.find(r => r.kind === 'capsule');
    assert.equal(capsuleRow?.failures.length, 1);

    let classified = 0;
    const registered: string[] = [];
    await sweepFailures(root, now + 1, {
      brain: async () => { classified++; return 'P0 long STRUCTURAL'; },
      register: (_version, cell) => { registered.push(cell.id); },
    });

    const rows = failures(root);
    assert.equal(rows.length, 1);
    const row = rows[0]!;
    assert.equal(row.line, 'Body capsule: lost');
    assert.equal(row.kind, 'loop');
    assert.equal(row.ref, 'batch:batch-lost-1');
    assert.equal(classified, 0, 'Body capsule lost failure must bypass generic RECOVERY classification');
    assert.deepEqual(registered, [], 'Body capsule lost failure must not create a FU-RECOVERY board cell');
    assert.equal(row.owner, 'RUN-DOCTOR');
    assert.equal(row.status, 'routed');
    assert.equal(row.cell, undefined);

    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      const doctorMail = store.list('RUN-DOCTOR');
      assert.equal(doctorMail.length, 1);
      assert.equal(doctorMail[0]!.intent, 'request');
      assert.equal(store.list('RECOVERY').length, 0);
    } finally { store.close(); }

    const closeReason = 'RUN-DOCTOR resolved lost capsule batch';
    await closeFailure(row.id, 'PR merged #42', root, now + 2, {
      pr: (n) => ({ number: n, state: 'MERGED', mergedAt: '2026-12-22T00:00:01Z', body: '' }),
      reason: closeReason,
    });
    const registeredAfterClose: string[] = [];
    await sweepFailures(root, now + 3, {
      brain: async () => { classified++; return 'P0 long STRUCTURAL'; },
      register: (_version, cell) => { registeredAfterClose.push(cell.id); },
    });
    assert.deepEqual(registeredAfterClose, []);
    const closed = failures(root).find(r => r.id === row.id)!;
    assert.equal(closed.status, 'closed');
    assert.equal(closed.owner, 'RUN-DOCTOR');
    assert.equal(closed.proof, `PR merged #42 · reason: ${closeReason}`);

    ctx.recorder.event('body-capsule-lost-routed', { owner: row.owner, status: row.status, closed: closed.status });
    return { ok: true };
  },
}];
