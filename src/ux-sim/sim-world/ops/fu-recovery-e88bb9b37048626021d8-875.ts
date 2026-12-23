// FU-RECOVERY-E88BB9B37048626021D8-875 — a lost capsule incident routes to RUN-DOCTOR, opens no repair cell, and stays closed after re-observation
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeFailure, failures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { runBodyCaptains } from '../../../kit/immune/body-captains.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-E88BB9B37048626021D8-875',
  title: 'Body capsule lost incidents route to RUN-DOCTOR without a repair cell and do not reopen after close',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.parse('2026-12-22T06:30:00Z');
    const conductorDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    mkdirSync(conductorDir, { recursive: true });
    // The exact incident behind the cell: the 12-08 spot-aws batch whose body capsule was lost.
    writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({
      goals: {},
      batches: {
        'fc-202612080005-2348': {
          id: 'fc-202612080005-2348', host: 'spot-aws-12080458-1f9920de',
          goals: ['GATE-DESK-SCALE-ROOM-VS-DISPATCH-ROOM', 'LAND-WARN-REVIEW-BLOCK'],
          at: '2026-12-08T00:05:17.107Z', state: 'lost', executionPath: 'capsule',
          lostAt: '2026-12-08T00:05:17.107Z',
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
    assert.equal(row.line, 'Body capsule: lost');
    assert.equal(row.kind, 'loop');
    assert.equal(row.ref, 'batch:fc-202612080005-2348');
    assert.equal(classified, 0, 'Body capsule lost failure must bypass generic RECOVERY classification');
    assert.deepEqual(registered, [], 'Body capsule lost failure must not create a FU-RECOVERY board cell');
    assert.equal(row.owner, 'RUN-DOCTOR');
    assert.equal(row.status, 'routed');
    assert.equal(row.cell, undefined);

    let handoffId = 0;
    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      const doctorMail = store.list('RUN-DOCTOR');
      assert.equal(doctorMail.length, 1);
      assert.equal(doctorMail[0]!.intent, 'request');
      handoffId = doctorMail[0]!.id;
      assert.equal(store.list('RECOVERY').length, 0);
    } finally { store.close(); }

    await closeFailure(row.id, 'test green synthetic-capsule-lost-recovery', root, now + 2);
    // The same lost batch observed again after the triage close (the 12-22 backfill re-sweep):
    // no second row, no repair cell, the closed incident stays closed.
    runBodyCaptains({ stateRoot: root, now: new Date(now + 30_000), census: null });
    const registeredAfterClose: string[] = [];
    await sweepFailures(root, now + 31_000, {
      brain: async () => { classified++; return 'P0 long STRUCTURAL'; },
      register: (_version, cell) => { registeredAfterClose.push(cell.id); },
    });
    assert.deepEqual(registeredAfterClose, []);
    rows = failures(root);
    assert.equal(rows.length, 1, 'The same lost evidence must not open a second incident row');
    const closed = rows[0]!;
    assert.equal(closed.status, 'closed');
    assert.equal(closed.owner, 'RUN-DOCTOR');
    assert.equal(closed.proof, 'test green synthetic-capsule-lost-recovery');
    assert.equal(classified, 0, 'Re-observation after close must not invoke generic RECOVERY classification');

    const storeAfter = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      const doctorMailAfter = storeAfter.list('RUN-DOCTOR', 0, 100, { includeAcked: true })
        .filter((m) => m.refs?.some((r) => r === `failure:${row.id}` || r.startsWith(`failure:${row.id}:`)));
      assert.equal(doctorMailAfter.length, 1, 'Re-observation and second sweep must not send a second RUN-DOCTOR handoff');
      assert.equal(doctorMailAfter[0]!.id, handoffId);
      assert.equal(storeAfter.list('RUN-DOCTOR', 0, 100, { includeAcked: true }).length, 1);
      assert.equal(storeAfter.list('RECOVERY', 0, 100, { includeAcked: true }).length, 0);
    } finally { storeAfter.close(); }

    ctx.recorder.event('body-capsule-lost-routed', { owner: row.owner, status: row.status, closed: closed.status });
    return { ok: true };
  },
}];
