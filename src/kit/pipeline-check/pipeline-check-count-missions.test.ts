import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, type ConductorPorts, type GoalRow } from '../fleet-conductor/graph-nodes.js';
import { judge, loadPipelineCheckPolicy, renderTable } from './index.js';
import { collectFacts, type ProbePorts, type ProbeRoots } from './probes.js';

const policy = loadPipelineCheckPolicy(undefined, doc => doc);
const base = mkdtempSync(join(process.cwd(), '.pipeline-count-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

async function probe(name: string, batches: Record<string, unknown> | null, answer: string | null = '1\n2\n', hosts = ['host-a'], unreachable: string[] = []) {
  const root = join(base, name);
  const roots: ProbeRoots = { stateRoot: root, seatState: root, elanousHome: root, gitDir: root, home: root };
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  if (batches) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches }));
  }
  const ports: ProbePorts = {
    now: () => new Date('2026-12-12T02:15:00Z'), hosts: () => hosts.map(host => ({ host, down: false, loadPerCpu: 0, local: false })),
    prevBranches: () => [], exec: async argv => argv[0] === 'ssh' ? (unreachable.includes(argv.at(-2)!) ? null : answer) : '',
  };
  return collectFacts(policy, roots, ports);
}

// origin/main 2fd9d4dd: this test fails with Expected: 11 / Received: 2; the preservation test passes.
test('counts distinct placed relay and native missions alongside capsule processes', async () => {
  const batches: Record<string, unknown> = {};
  for (let i = 0; i < 9; i++) batches[`mission-${i}`] = { state: 'placed', host: 'host-a', executionPath: 'mission', missionDoor: i % 2 ? 'native' : 'relay', missionId: `mission-${i}` };
  batches.duplicate = { state: 'placed', host: 'host-a', executionPath: 'mission', missionDoor: 'relay', missionId: 'mission-0' };
  batches.finished = { state: 'harvested', host: 'host-a', executionPath: 'mission', missionId: 'finished' };
  batches.capsule = { state: 'placed', host: 'host-a', executionPath: 'capsule', missionId: 'not-a-mission' };
  batches.other = { state: 'placed', host: 'other-host', executionPath: 'mission', missionId: 'unrelated' };
  const facts = await probe('mixed', batches);
  const verdict = judge(facts, policy);
  const check = verdict.stages.find(s => s.stage === 'implement')?.checks.find(c => c.measure === 'capsules');
  expect(facts.measures.capsules).toBe(11);
  expect(facts.hosts[0]?.capsules).toBe(11);
  expect(check?.value).toBe(11);
  expect(check?.severity).toBe(0);
  expect(renderTable(facts, verdict, [], policy.landTargetPerHour)).toContain('capsules=11');
});

test('preserves capsule-only and unreachable host readings', async () => {
  const normal = await probe('capsule-only', {});
  expect(normal.measures.capsules).toBe(2);
  expect(normal.hosts[0]?.capsules).toBe(2);
  const unavailable = await probe('unreachable', { m: { state: 'placed', host: 'host-a', executionPath: 'mission', missionId: 'm' } }, null);
  expect(unavailable.measures.capsules).toBeNull();
  expect(unavailable.hosts[0]?.capsules).toBeNull();
});

test('counts relay and native missions persisted by conductor placement', async () => {
  const dir = join(base, 'conductor', 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-12T02:14:00Z');
  const loaded = loadFleetConductorPolicy();
  const fleetPolicy = { ...loaded, yield: { ...loaded.yield, capsuleShare: 0, relayMissionsMax: 1 } }; // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
  const runId = 'pipeline-placement';
  const unexpected = () => { throw new Error('Unexpected conductor port during placement'); };
  const ports: ConductorPorts = {
    boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
    readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected,
    prView: unexpected, accountPin: unexpected, launch: unexpected,
    hosts: () => ['host-a', 'host-b'],
    missionAvailable: host => host === 'host-a'
      ? { door: 'relay', why: 'relay available' }
      : { door: 'native', why: 'native available' },
    prepareRelayMission: () => ({ ok: true, url: 'http://relay.example' }),
    launchMission: (_host, _batch, _goal, launch) => ({ ok: true, id: launch.agent }),
    readMission: (_host, batchId, missionId) => ({ status: 'running' as const, id: missionId ?? batchId }),
  };
  const goals: Record<string, GoalRow> = {};
  for (const id of ['first', 'second']) {
    goals[id] = {
      id, title: id, version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal',
      done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], goal: 'Implement',
    };
  }
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: runId, paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
  expect(nodePlace({ dir, now, policy: fleetPolicy, ports, runId }).outcome).toBe('placed');

  const facts = await probe('conductor', null, '0\n0\n', ['host-a', 'host-b']);
  expect(facts.hosts.map(host => [host.host, host.capsules])).toEqual([['host-a', 1], ['host-b', 1]]);
  expect(facts.measures.capsules).toBe(2);
});

test('attributes a duplicate mission to its latest reachable placement regardless of ledger order', async () => {
  const older = { state: 'placed', host: 'host-a', executionPath: 'mission', missionId: 'same', at: '2026-12-12T02:12:00Z' };
  const newer = { ...older, host: 'host-b', at: '2026-12-12T02:13:00Z' };
  for (const [name, batches] of Object.entries({ forward: { older, newer }, reversed: { newer, older } })) {
    const facts = await probe(name, batches, '0\n0\n', ['host-a', 'host-b']);
    expect(facts.hosts.map(host => [host.host, host.capsules])).toEqual([['host-a', 0], ['host-b', 1]]);
    expect(facts.measures.capsules).toBe(1);
  }
});

test('reports unknown capsule counts and severity when the conductor ledger cannot be read', async () => {
  const corrupt = join(base, 'corrupt', 'loop-agents', 'fleet-conductor');
  mkdirSync(corrupt, { recursive: true });
  writeFileSync(join(corrupt, 'ledger.json'), '{broken');
  const missingBatches = join(base, 'missing-batches', 'loop-agents', 'fleet-conductor');
  mkdirSync(missingBatches, { recursive: true });
  writeFileSync(join(missingBatches, 'ledger.json'), JSON.stringify({ goals: {} }));
  const badBatches = join(base, 'bad-batches', 'loop-agents', 'fleet-conductor');
  mkdirSync(badBatches, { recursive: true });
  writeFileSync(join(badBatches, 'ledger.json'), JSON.stringify({ goals: {}, batches: [] }));
  const corruptBatchRow = join(base, 'corrupt-batch-row', 'loop-agents', 'fleet-conductor');
  mkdirSync(corruptBatchRow, { recursive: true });
  writeFileSync(join(corruptBatchRow, 'ledger.json'), JSON.stringify({ goals: {}, batches: { b1: null } }));
  for (const name of ['missing', 'corrupt', 'missing-batches', 'bad-batches', 'corrupt-batch-row']) {
    const facts = await probe(name, null);
    const verdict = judge(facts, policy);
    const check = verdict.stages.find(stage => stage.stage === 'implement')?.checks.find(check => check.measure === 'capsules');
    expect(facts.unreadable.conductor).toBeString();
    expect(facts.measures.capsules).toBeNull();
    expect(facts.hosts[0]).toMatchObject({ reachable: true, capsules: null });
    expect(check).toMatchObject({ value: null, severity: null });
    expect(verdict.bottleneck).toBe('unknown');
  }
});

test.each([
  ['missing-state', {}],
  ['missing-mission-id', { state: 'placed', executionPath: 'mission', host: 'host-a' }],
  ['missing-host', { state: 'placed', executionPath: 'mission', missionId: 'm' }],
] as const)('keeps implement unknown for an incomplete batch (%s)', async (name, batch) => {
  const facts = await probe(name, { incomplete: batch });
  const verdict = judge(facts, policy);
  const check = verdict.stages.find(s => s.stage === 'implement')?.checks.find(c => c.measure === 'capsules');
  expect(check).toMatchObject({ value: null, severity: null });
  expect(facts.measures.capsules).toBeNull();
  expect(facts.hosts[0]).toMatchObject({ reachable: true, capsules: null });
  expect(facts.unreadable.conductor).toBeString();
  expect(verdict.bottleneck).toBe('unknown');
});

test('breaks placement ties consistently and falls back to a reachable placement', async () => {
  const first = { state: 'placed', host: 'host-a', executionPath: 'mission', missionId: 'same', at: '2026-12-12T02:12:00Z' };
  const second = { ...first, host: 'host-b' };
  for (const [name, batches] of Object.entries({ tie: { first, second }, reverseTie: { second, first } })) {
    const facts = await probe(name, batches, '0\n0\n', ['host-a', 'host-b']);
    expect(facts.hosts.map(host => host.capsules)).toEqual([1, 0]);
  }
  const newer = { ...second, at: '2026-12-12T02:13:00Z' };
  const facts = await probe('partial', { newer, first }, '0\n0\n', ['host-a', 'host-b'], ['host-b']);
  expect(facts.hosts.map(host => host.capsules)).toEqual([1, null]);
  expect(facts.measures.capsules).toBe(1);
});
