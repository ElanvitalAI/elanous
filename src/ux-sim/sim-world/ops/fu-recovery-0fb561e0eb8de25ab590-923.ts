// FU-RECOVERY-0FB561E0EB8DE25AB590-923 — a refused capsule incident routes to RUN-DOCTOR, opens no repair cell, and stays closed
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeFailure, failures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { runBodyCaptains } from '../../../kit/immune/body-captains.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-0FB561E0EB8DE25AB590-923',
  title: 'Body capsule refused incidents route to RUN-DOCTOR without a repair cell and do not reopen after close',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.parse('2026-12-21T21:32:00Z');
    const conductorDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    mkdirSync(conductorDir, { recursive: true });
    // The exact incident behind the cell: the 12-12 msb1 batch that refused DESIGN-FIGMA-REST-IN-DESIGN.
    writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({
      goals: {},
      batches: {
        'fc-202612120825-11561': {
          id: 'fc-202612120825-11561', host: 'msb1', goals: ['DESIGN-FIGMA-REST-IN-DESIGN'],
          at: '2026-12-12T08:25:20.931Z', state: 'refused', executionPath: 'capsule',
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

    let rows = failures(root);
    assert.equal(rows.length, 1);
    const row = rows[0]!;
    assert.equal(row.line, 'Body capsule: refused');
    assert.equal(row.kind, 'loop');
    assert.equal(row.ref, 'batch:fc-202612120825-11561');
    assert.equal(classified, 0, 'Body capsule refused failure must bypass generic RECOVERY classification');
    assert.deepEqual(registered, [], 'Body capsule refused failure must not create a FU-RECOVERY board cell');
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

    // A pull request that is not this row's own repair closes it only with a reason, and the reason stays in the proof.
    await assert.rejects(closeFailure(row.id, 'PR merged #42', root, now + 2), /--reason/);
    await closeFailure(row.id, 'PR merged #42', root, now + 2, { reason: 'The repair landed there', pr: number => ({ number, state: 'MERGED', mergedAt: '2026-12-21T00:00:00Z', body: '' }) });
    // The same refused batch observed again after the first triage closed: no second row, no repair cell.
    runBodyCaptains({ stateRoot: root, now: new Date(now + 30_000), census: null });
    const registeredAfterClose: string[] = [];
    await sweepFailures(root, now + 31_000, {
      brain: async () => { classified++; return 'P0 long STRUCTURAL'; },
      register: (_version, cell) => { registeredAfterClose.push(cell.id); },
    });
    assert.deepEqual(registeredAfterClose, []);
    rows = failures(root);
    assert.equal(rows.length, 1, 'The same refused evidence must not open a second incident row');
    const closed = rows[0]!;
    assert.equal(closed.status, 'closed');
    assert.equal(closed.owner, 'RUN-DOCTOR');
    assert.equal(closed.proof, 'PR merged #42 · reason: The repair landed there');

    ctx.recorder.event('body-capsule-refused-routed', { owner: row.owner, status: row.status, closed: closed.status });
    return { ok: true };
  },
}];
