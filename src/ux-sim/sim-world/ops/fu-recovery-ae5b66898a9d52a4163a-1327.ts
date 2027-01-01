// FU-RECOVERY-AE5B66898A9D52A4163A-1327 — Route stalled seat-tab hand-tab failures to RUN-DOCTOR without creating a RECOVERY cell
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeFailure, failures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { runBodyCaptains } from '../../../kit/immune/body-captains.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy, type RegistryFacts } from '../../../worker/profile.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-RECOVERY-AE5B66898A9D52A4163A-1327',
    title: 'Route stalled seat-tab hand-tab failures to RUN-DOCTOR without creating a RECOVERY cell',
    async run(ctx) {
      const root = ctx.universeRoot;
      const heartbeatAt = 1797893392266;
      const now = heartbeatAt + 60_000;
      const conductorDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      mkdirSync(conductorDir, { recursive: true });
      writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));

      const registry: RegistryFacts[] = [
        {
          id: 'worker-pd912f217',
          kind: 'pane-agent',
          host: null,
          owner: null,
          parent: null,
          actualState: 'stalled',
          updatedAt: new Date(heartbeatAt).toISOString(),
          capabilitiesJson: null,
        },
        {
          id: 'worker-pd912f218',
          kind: 'pane-agent',
          host: null,
          owner: null,
          parent: null,
          actualState: 'stalled',
          updatedAt: new Date(heartbeatAt).toISOString(),
          capabilitiesJson: null,
        },
      ];

      const census = buildWorkerCensus({
        hands: [],
        discovery: null,
        registry,
        policy: loadWorkerProfilePolicy(),
        census: loadCensusPolicy(),
        now,
      });

      const captains = runBodyCaptains({ stateRoot: root, now: new Date(now), census });
      const handTab = captains.find(r => r.kind === 'hand-tab');
      assert.ok(handTab, 'expected hand-tab captain row');
      assert.equal(handTab.observed, 2);
      assert.equal(handTab.failures.length, 2);

      let classified = 0;
      const registered: string[] = [];
      await sweepFailures(root, now + 1, {
        brain: async () => { classified++; return 'P0 long STRUCTURAL'; },
        register: (_version, cell) => { registered.push(cell.id); },
      });

      const rows = failures(root);
      assert.equal(rows.length, 1, 'stalled seat-tab workers fold into one cause row');
      const row = rows[0]!;
      assert.equal(row.line, 'Body hand-tab: stalled');
      assert.equal(row.kind, 'loop');
      assert.equal(row.count, 2);
      assert.equal(classified, 0, 'Body hand-tab stalled failure must bypass generic RECOVERY classification');
      assert.deepEqual(registered, [], 'Body hand-tab stalled failure must not create a FU-RECOVERY board cell');
      assert.equal(row.owner, 'RUN-DOCTOR');
      assert.equal(row.status, 'routed');
      assert.equal(row.cell, undefined);

      const store = openMsgStore(join(root, 'msg', 'messages.db'));
      try {
        const doctorMail = store.list('RUN-DOCTOR');
        assert.equal(doctorMail.length, 1);
        assert.equal(doctorMail[0]!.intent, 'request');
        assert.equal(store.list('RECOVERY').length, 0);
      } finally {
        store.close();
      }

      // A pull request that is not this row's own repair closes it only with a reason, and the reason stays in the proof.
      await assert.rejects(closeFailure(row.id, 'PR merged #42', root, now + 2), /--reason/);
      await closeFailure(row.id, 'PR merged #42', root, now + 2, { reason: 'The repair landed there', pr: number => ({ number, state: 'MERGED', mergedAt: '2026-12-21T00:00:00Z', body: '' }) });
      const registeredAfterClose: string[] = [];
      await sweepFailures(root, now + 3, {
        brain: async () => { classified++; return 'P0 long STRUCTURAL'; },
        register: (_version, cell) => { registeredAfterClose.push(cell.id); },
      });
      assert.deepEqual(registeredAfterClose, []);
      const closed = failures(root).find(r => r.id === row.id)!;
      assert.equal(closed.status, 'closed');
      assert.equal(closed.owner, 'RUN-DOCTOR');
      assert.equal(closed.proof, 'PR merged #42 · reason: The repair landed there');

      ctx.recorder.event('seat-tab-stalled-routed', {
        owner: row.owner,
        status: row.status,
        closed: closed.status,
        count: row.count,
      });
      return { ok: true };
    },
  },
];
