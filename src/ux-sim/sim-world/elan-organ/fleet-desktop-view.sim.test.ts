import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel';
import { handleFleetView } from '../../../nexus/api/fleet-view';
import { fleetView } from '../../../domains/fleet-view';

test('Fleet view real entry: capsule rows, empty fleet and host loss', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-desktop-'));
  try {
    for (const suffix of ['PROOF', 'EMPTY', 'HOST-OFFLINE']) {
      const id = `GOAL-FLEET-DESKTOP-VIEW-${suffix}`;
      const result = await runSimWorlds({ worldId: 'elan-organ', only: id,
        engine: 'graph', seed: 1, stateRoot: root, runId: suffix, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(r => [r.scenario, r.verdict, r.diffFirstLine])).toEqual([[id, 'pass', null]]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('missing producer or failed registry never fabricates zero KPI or an empty fleet', () => {
  const req = new Request('http://fixture.test/v1/fleet/view');
  expect(handleFleetView(req, { authorize: () => false, snapshot: () => { throw Error('must not read'); } }).status).toBe(401);
  expect(handleFleetView(new Request(req, { method: 'POST' }), { authorize: () => true }).status).toBe(405);
  expect(handleFleetView(req, { authorize: () => true }).status).toBe(503);
  expect(handleFleetView(req, { authorize: () => true, snapshot: () => { throw Error('unreadable'); } }).status).toBe(503);
  const snapshot = { revision: 0, at: '2026-12-20T00:00:00Z', maxFreshnessMs: 30000, workers: [], hosts: [] };
  expect(fleetView(snapshot).kpis).toEqual({ memoryOutput: null, diskOutput: null, share: null, landings: null });
  expect(fleetView(snapshot, { window: { hours: 0, jobs: 0, subagentJobs: 1, usableOutputs: 1,
    landings: 0, memoryGbHours: NaN, diskGbHours: 0 } }).kpis).toEqual({ memoryOutput: null, diskOutput: null, share: null, landings: null });
});
