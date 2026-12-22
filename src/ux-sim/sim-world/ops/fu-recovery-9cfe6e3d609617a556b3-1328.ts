import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { runBodyCaptains } from '../../../kit/immune/body-captains.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy, type RegistryFacts } from '../../../worker/profile.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-RECOVERY-9CFE6E3D609617A556B3-1328',
    title: 'Ignore terminal failed worker rows in body captains',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now = new Date('2026-12-22T00:00:00.000Z');
      const conductorDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      mkdirSync(conductorDir, { recursive: true });
      writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));

      const registry: RegistryFacts[] = [
        {
          id: 'worker-p9cfe6e3d',
          kind: 'pane-agent',
          host: null,
          owner: null,
          parent: null,
          actualState: 'failed',
          updatedAt: now.toISOString(),
          capabilitiesJson: null,
        },
        {
          id: 'worker-stalled-hand',
          kind: 'agent',
          host: 'sim-host',
          owner: 'SIM',
          parent: null,
          actualState: 'stalled',
          updatedAt: now.toISOString(),
          capabilitiesJson: JSON.stringify({ fleet: { driver: 'hand' } }),
        },
      ];

      const census = buildWorkerCensus({
        hands: [],
        discovery: null,
        registry,
        policy: loadWorkerProfilePolicy(),
        census: loadCensusPolicy(),
        now: +now,
      });

      const rows = runBodyCaptains({ stateRoot: root, now, census });
      const handTab = rows.find(r => r.kind === 'hand-tab');
      assert.ok(handTab, 'expected hand-tab captain row');
      const inbox = failures(root);
      assert.equal(inbox.length, 1, `expected only stalled worker in inbox, got: ${JSON.stringify(inbox.map(f => ({ ref: f.ref, line: f.line })))}`);
      assert.equal(inbox[0]!.line, 'Body hand-tab: stalled');
      assert.equal(inbox[0]!.ref, 'worker:worker-stalled-hand');
      assert.equal(handTab.failures.length, 1);

      ctx.recorder.event('body-captains-checked', {
        handTabObserved: handTab.observed,
        handTabFailures: handTab.failures.length,
        inboxLines: inbox.map(f => f.line),
      });
      return { ok: true };
    },
  },
];
