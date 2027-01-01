// GOAL-LAND-REPAIR-50618-PROOF — Working seat-tab/cli/shell/browser panes past heartbeat_stale_min do not trigger Body hand-tab: stalled; explicit stalled still does.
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
    id: 'GOAL-LAND-REPAIR-50618-PROOF',
    title: 'Working seat-tab/cli/shell/browser panes past heartbeat_stale_min do not trigger Body hand-tab: stalled',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now = new Date('2026-12-22T00:00:00.000Z');
      const conductorDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      mkdirSync(conductorDir, { recursive: true });
      writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));

      const staleUpdatedAt = new Date(+now - 45 * 60_000).toISOString();
      const registry: RegistryFacts[] = [
        {
          id: 'worker-pdedeaf86',
          kind: 'pane-agent',
          host: null,
          owner: null,
          parent: null,
          actualState: 'working',
          updatedAt: staleUpdatedAt,
          capabilitiesJson: null,
        },
        {
          id: 'cli-1',
          kind: 'cli',
          host: 'sim-host',
          owner: null,
          parent: null,
          actualState: 'working',
          updatedAt: staleUpdatedAt,
          capabilitiesJson: null,
        },
        {
          id: 'shell-1',
          kind: 'shell',
          host: 'sim-host',
          owner: null,
          parent: null,
          actualState: 'working',
          updatedAt: staleUpdatedAt,
          capabilitiesJson: null,
        },
        {
          id: 'browser-1',
          kind: 'browser',
          host: 'sim-host',
          owner: null,
          parent: null,
          actualState: 'working',
          updatedAt: staleUpdatedAt,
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
      const handTab = rows.find((r) => r.kind === 'hand-tab');
      assert.ok(handTab, 'expected hand-tab captain row');
      assert.equal(handTab.observed, 3);
      const inbox = failures(root);
      assert.equal(inbox.length, 1, `expected only explicit stalled hand in inbox, got: ${JSON.stringify(inbox.map((f) => ({ ref: f.ref, line: f.line })))}`);
      assert.equal(inbox[0]!.line, 'Body hand-tab: stalled');
      assert.equal(inbox[0]!.ref, 'worker:worker-stalled-hand');
      assert.equal(handTab.failures.length, 1);

      ctx.recorder.event('body-captains-checked', {
        handTabObserved: handTab.observed,
        handTabFailures: handTab.failures.length,
        inboxLines: inbox.map((f) => f.line),
      });
      return { ok: true };
    },
  },
];
