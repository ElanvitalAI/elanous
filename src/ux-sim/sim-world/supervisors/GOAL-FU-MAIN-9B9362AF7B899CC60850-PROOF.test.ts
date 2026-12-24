import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyGoalWrite, type GoalWrite } from '../../../kit/fleet-conductor/goal-queue.js';
import type { Row } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePass, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { harvestPaths, parseHarvestRoutePolicy, readHarvestRows } from '../../../kit/fleet-harvest-route/index.js';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';

const id = 'FU-MAIN-9B9362AF7B899CC60850';
const reportedFile = 'src/autopilot/elanous-builtin-runner.test.ts';
const actualFile = 'src/session/chat.test.ts';

function assertGreen(args: string[]): void {
  const [command, ...argv] = sceneChildTestCommand(args);
  const result = spawnSync(command!, argv, { encoding: 'utf8', env: sceneChildTestEnv(), timeout: 120_000 }); // 출처: #90986 loaded host test budget
  const out = result.stdout + result.stderr;
  expect(result.status, out).toBe(0);
  expect(out).toMatch(/\b[1-9]\d* pass\b/);
  expect(out).toMatch(/\b0 fail\b/);
}

test('reported file runs green', () => {
  assertGreen([reportedFile]);
});

test('named test at its actual location runs green', () => {
  assertGreen([actualFile, '-t', 'forwards core-turn synthesized userText on the goal-loop hop']);
});

test('retry keeps the reported target pinned and does not apply twice', () => {
  const goals = { [id]: { id, status: 'failed', attempts: 1, files: [reportedFile], at: '2026-12-23T00:00:00Z', triedHosts: ['host-a'] } } as unknown as Record<string, Row>; // 출처: #50422 failed capsule fixture
  const write = { op: 'launch', at: '2026-12-23T00:01:00Z', id, row: { id, status: 'verified', at: '2026-12-23T00:01:00Z' }, retry: true, keepHosts: true } as unknown as GoalWrite;
  applyGoalWrite(goals, write);
  expect(goals[id]).toMatchObject({ id, status: 'verified', files: [reportedFile], attempts: 2, triedHosts: ['host-a'] }); // 출처: #50422 failed capsule and retry
  const once = JSON.stringify(goals);
  applyGoalWrite(goals, write);
  expect(JSON.stringify(goals)).toBe(once);
});

test('a hypothetical open PR is claimed once, not recorded as landed', async () => {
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
