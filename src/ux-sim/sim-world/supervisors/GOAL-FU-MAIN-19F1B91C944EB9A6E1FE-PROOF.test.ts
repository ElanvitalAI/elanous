import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyGoalWrite, type GoalWrite } from '../../../kit/fleet-conductor/goal-queue.js';
import type { Row } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePass, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { harvestPaths, parseHarvestRoutePolicy, readHarvestRows } from '../../../kit/fleet-harvest-route/index.js';

const id = 'FU-MAIN-19F1B91C944EB9A6E1FE';
const target = 'src/ux-sim/sim-world/supervisors/GOAL-READINESS-MANUAL-CHECKLISTS-PROOF.test.ts';

test('the named recovery check runs and passes, not merely zero selected tests', () => {
  const result = spawnSync('bun', ['test', target, '-t', 'review: gh_auth holds until repaired'], { encoding: 'utf8', timeout: 120_000 }); // 출처: #90986 loaded host test budget
  const out = result.stdout + result.stderr;
  expect(result.status, out).toBe(0);
  expect(out).toMatch(/\b1 pass\b/);
  expect(out).toMatch(/\b0 fail\b/);
});

test('retry preserves pinned target after a failed capsule and is idempotent', () => {
  const prior = { id, status: 'failed', attempts: 1, files: [target], at: '2026-12-23T00:00:00Z', triedHosts: ['host-a'] }; // 출처: #50422 failed capsule fixture
  const goals = { [id]: prior } as unknown as Record<string, Row>;
  const write = { op: 'launch', at: '2026-12-23T00:01:00Z', id, row: { id, status: 'verified', at: '2026-12-23T00:01:00Z' }, retry: true, keepHosts: true } as unknown as GoalWrite;
  applyGoalWrite(goals, write);
  expect(goals[id]).toMatchObject({ id, status: 'verified', files: [target], attempts: 2, triedHosts: ['host-a'] }); // 출처: #50422 failed capsule and retry
  const once = JSON.stringify(goals);
  applyGoalWrite(goals, write);
  expect(JSON.stringify(goals)).toBe(once);
});

test('open PR is claimed by the conductor but is not reported landed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fu-main-harvest-'));
  try {
    const now = new Date('2026-12-23T04:00:00Z');
    const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const policy = parseHarvestRoutePolicy(Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/fleet-harvest-route.yaml'), 'utf8')));
    const paths = harvestPaths(dir, policy);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: { 7: { pr: 7, state: 'pass', head, cell: id, at: now.toISOString() } } }));
    const ports = { prView: () => ({ state: 'OPEN', isDraft: true, head, createdAt: '2026-12-23T03:50:00Z' }), prReady: () => true, hosts: () => [], readBatch: () => null } as unknown as ConductorPorts;
    const deps: ConductorDeps = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports, harvestRoute: { paths, policy } };
    await nodePass(deps);
    nodeHarvest(deps);
    nodeHarvest(deps);
    const rows = readHarvestRows(paths);
    expect(rows.filter(row => row.event === 'claim' && row.granted && row.pr === 7 && row.head === head)).toHaveLength(1);
    expect(rows.filter(row => row.event === 'landed')).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
