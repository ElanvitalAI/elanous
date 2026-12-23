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
    id: 'FU-MAIN-0E2B368F2F1B2E9223A3',
    title: 'Distinct body states stay separate while same-state workers coalesce',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now = new Date('2026-12-22T00:00:00.000Z');
      const conductorDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      mkdirSync(conductorDir, { recursive: true });
      writeFileSync(
        join(conductorDir, 'ledger.json'),
        JSON.stringify({
          goals: {},
          batches: {
            'batch-lost-1': {
              id: 'batch-lost-1',
              host: 'sim-host-a',
              goals: ['GOAL-1'],
              at: now.toISOString(),
              lostAt: now.toISOString(),
              state: 'lost',
              executionPath: 'capsule',
            },
            'batch-refused-1': {
              id: 'batch-refused-1',
              host: 'sim-host-b',
              goals: ['GOAL-2'],
              at: now.toISOString(),
              state: 'refused',
              executionPath: 'capsule',
            },
          },
          pregates: {},
        }),
      );

      const registry: RegistryFacts[] = [
        {
          id: 'worker-hand-1',
          kind: 'agent',
          host: 'sim-host-a',
          owner: 'SIM',
          parent: null,
          actualState: 'stalled',
          updatedAt: now.toISOString(),
          capabilitiesJson: JSON.stringify({ fleet: { driver: 'hand' } }),
        },
        {
          id: 'worker-hand-2',
          kind: 'agent',
          host: 'sim-host-b',
          owner: 'SIM',
          parent: null,
          actualState: 'stalled',
          updatedAt: now.toISOString(),
          capabilitiesJson: JSON.stringify({ fleet: { driver: 'hand' } }),
        },
        {
          id: 'worker-ta-1',
          kind: 'agent',
          host: 'sim-host-a',
          owner: 'SIM',
          parent: null,
          actualState: 'stalled',
          updatedAt: now.toISOString(),
          capabilitiesJson: JSON.stringify({ fleet: { driver: 'ta' } }),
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
      const capsule = rows.find(r => r.kind === 'capsule');
      const handTab = rows.find(r => r.kind === 'hand-tab');
      const taPod = rows.find(r => r.kind === 'ta-pod');
      assert.ok(capsule && handTab && taPod, 'expected capsule, hand-tab, and ta-pod captain rows');

      assert.equal(capsule.failures.length, 2);
      assert.notEqual(capsule.failures[0], capsule.failures[1], 'distinct capsule states must not coalesce');
      assert.equal(handTab.failures.length, 2);
      assert.equal(handTab.failures[0], handTab.failures[1], 'same-state hand-tab workers must coalesce to one failure id');
      assert.equal(taPod.failures.length, 1);

      const inbox = failures(root);
      const summary = inbox.map(f => ({ line: f.line, count: f.count }));
      assert.deepEqual(summary, [
        { line: 'Body capsule: lost', count: 1 },
        { line: 'Body capsule: refused', count: 1 },
        { line: 'Body ta-pod: stalled', count: 1 },
        { line: 'Body hand-tab: stalled', count: 2 },
      ]);

      ctx.recorder.event('body-captains-coalesce-checked', {
        inboxCount: inbox.length,
        summary,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 2,
        completed: 2,
        hints: 0,
        calls: 1,
        costUsd: 0,
        timeMs: 1,
      });
      return { ok: true };
    },
  },
];
