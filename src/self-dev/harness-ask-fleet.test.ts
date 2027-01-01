import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { simCli } from '../ux-sim/in-process-cli.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { writeHost } from '../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { liveWriteRows } from '../kit/host-readiness/live.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conductorOverflowFleet } from '../kit/fleet-conductor/external-goal.js';
import { contractDocumentBlock } from '../kit/goal-contract/index.js';
import { batchGoalFromRow, loadFleetConductorPolicy, nodeHarvest, nodePlace, recordAskEnvelope, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../kit/fleet-conductor/graph-nodes.js';
import { loadRunLedger, runLedgerDir } from '../self-implement/run-ledger.js';
import { parseFleetBatchPolicy, runFleetBatch, type RunFleetBatchInput } from '../worker/fleet-batch.js';
import type { FleetSpawnRequest } from '../worker/fleet.js';
import { parseGoalsText } from '../cli/fleet-cli.js';
import type { RunLedgerEntry } from '../self-implement/run-ledger.js';
import { planAskFleet, recordAskFleetRefusal, submitAskFleet } from './harness-ask-fleet.js';

const policy = parseFleetBatchPolicy(readFileSync('graphs/policies/worker-fleet.yaml', 'utf8')).policy!;
const host = { hostname: 'hq-test', totalRamMb: 65536, freeRamMb: 32000, cpus: 18, load1: 88 };
const byHost = { 'hq-test': { idle: 0, working: 4 }, 'worker-a': { idle: 1, working: 3 }, 'worker-b': { idle: 2, working: 0 } };

test('an unresolved local ask stays local', () => {
  expect(planAskFleet({ requested: 'local', host, hqHost: null, hqIdentity: 'unknown', byHost, policy }))
    .toEqual({ substrate: 'local' });
});

test('HQ without capacity plans a remote fleet host and explains why', () => {
  expect(planAskFleet({ requested: 'local', host, hqHost: 'hq-test', hqIdentity: 'hq', byHost, policy })).toMatchObject({ substrate: 'fleet', host: 'worker-b', why: expect.stringContaining('cpu') });
});

test('the plan names only a host the conductor places on', () => {
  const census = { 'hq-test': { idle: 0, working: 4 }, 'spot-1': { idle: 9, working: 0 }, 'worker-b': { idle: 1, working: 2 } };
  expect(planAskFleet({ requested: 'local', host, hqHost: 'hq-test', hqIdentity: 'hq', byHost: census, policy, routable: new Set(['worker-b']) }))
    .toMatchObject({ substrate: 'fleet', host: 'worker-b' });
  // the census names nobody the conductor places on: the goal still stands in the line, for one it does place on
  for (const named of ['worker-z', 'spot-1']) expect(planAskFleet({ requested: 'fleet', host, hqHost: 'hq-test', byHost: { [named]: { idle: 5, working: 0 } }, policy, routable: new Set(['hq-test', 'worker-b']) }))
    .toMatchObject({ substrate: 'fleet', host: 'worker-b', why: expect.stringContaining('names nobody') });
  expect(planAskFleet({ requested: 'fleet', host, hqHost: 'hq-test', byHost: {}, policy, routable: new Set(['hq-test']) })).toMatchObject({ host: null, why: expect.stringContaining('no conductor-routable host') });
});

test('an empty conductor host list refuses — it is not read as «no filter»', () => {
  expect(planAskFleet({ requested: 'fleet', host, hqHost: 'hq-test', byHost: { 'worker-b': { idle: 3, working: 0 } }, policy, routable: new Set() }))
    .toMatchObject({ substrate: 'fleet', host: null, why: expect.stringContaining('no conductor-routable host') });
});

test('a plan with no host writes one fleet-refused row with reason and next action', () => {
  const rows: RunLedgerEntry[] = [];
  recordAskFleetRefusal({ runId: 'run-x', why: 'explicit fleet · worker census names no other host', correlation: 'c-1', append: e => rows.push(e) });
  expect(rows).toEqual([{ runId: 'run-x', event: 'fleet-refused', data: { substrate: 'fleet', host: null, reason: 'explicit fleet · worker census names no other host', next: 'check worker census and retry', correlation: 'c-1' } }]);
});

test('local and pod are preserved when automatic overflow does not apply', () => {
  expect(planAskFleet({ requested: 'local', host: { ...host, load1: 0 }, hqHost: 'hq-test', hqIdentity: 'hq', byHost, policy })).toMatchObject({ substrate: 'local' });
  expect(planAskFleet({ requested: 'pod', host, hqHost: 'hq-test', byHost, policy })).toMatchObject({ substrate: 'pod' });
  expect(planAskFleet({ requested: 'local', host, hqHost: 'another', hqIdentity: 'other', byHost, policy })).toMatchObject({ substrate: 'local' });
});

test('explicit fleet selects a different host even away from HQ', () => {
  expect(planAskFleet({ requested: 'fleet', host: { ...host, hostname: 'worker-a', load1: 0 }, hqHost: 'hq-test', byHost, policy }))
    .toMatchObject({ substrate: 'fleet', host: 'worker-b', why: expect.stringContaining('explicit fleet') });
});

test('explicit fleet excludes both current host and actual HQ, including aliases', () => {
  const census = { 'HQ-TEST.example': { idle: 99, working: 0 }, 'worker-a.example': { idle: 98, working: 0 }, 'worker-b': { idle: 1, working: 0 } };
  expect(planAskFleet({ requested: 'fleet', host: { ...host, hostname: 'worker-a' }, hqHost: 'hq-test', byHost: census, policy }))
    .toMatchObject({ substrate: 'fleet', host: 'worker-b' });
  expect(planAskFleet({ requested: 'fleet', host: { ...host, hostname: 'worker-a' }, hqHost: 'hq-test', byHost: { 'HQ-TEST.example': census['HQ-TEST.example'] }, policy }))
    .toMatchObject({ substrate: 'fleet', host: null });
});

test('batch forwards one goal and its base, seat and correlation to the child', async () => {
  const requests: FleetSpawnRequest[] = [];
  const fleet = {
    async spawn(req: FleetSpawnRequest) { requests.push(req); return { ok: true, workerId: 'w1', driver: 'child-harness', selection: null }; },
    async collect() { return { workerId: 'w1', state: 'done', final: true, result: { ok: true, summary: 'done' }, tail: null, cleanup: null }; },
    async stop() { return { ok: true, detail: 'stopped' }; },
  } as RunFleetBatchInput['fleet'];
  const goal = { id: 'ask-1', goal: 'exact body\nsecond line', base: 'feature/base', seat: 'OP', correlation: 'request-42', askRunId: 'run-123' };
  const parsed = parseGoalsText(JSON.stringify([goal]));
  expect(parsed).toEqual([goal]);
  const result = await runFleetBatch({ goals: parsed as RunFleetBatchInput['goals'], kind: 'child-harness', fleet, host: { ...host, hostname: 'worker-b', load1: 0 }, policy, sleep: async () => {} });
  expect(result.envelopes).toHaveLength(1);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ goal: goal.goal, params: { base: goal.base, seat: goal.seat, correlation: goal.correlation, askRunId: goal.askRunId } });
});

test('conductor keeps the ask identity and unmodified goal in its verified row', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ask-fleet-'));
  try {
    const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'ask' });
    const result = await fleet.spawn({ target: 'child-harness', owner: 'OP', goal: 'title\nbody\n', params: { askRunId: 'ask-123', base: 'feature/base', seat: 'OP', correlation: 'req-123' } });
    expect(result.ok).toBe(true);
    const rows = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).goals;
    expect(Object.values(rows)).toHaveLength(1);
    const row = Object.values(rows)[0] as GoalRow;
    expect(row).toMatchObject({ goal: 'title\nbody\n', status: 'verified', base: 'feature/base', seat: 'OP', correlation: 'req-123', askRunId: 'ask-123' });
    expect(batchGoalFromRow(row, row.goal!, null)).toEqual({ id: row.id, goal: 'title\nbody\n', files: [], base: 'feature/base', seat: 'OP', correlation: 'req-123', askRunId: 'ask-123' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ask submission joins the conductor worker and the run ledger', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ask-fleet-submit-'));
  try {
    const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'ask' });
    const entries: RunLedgerEntry[] = [];
    const result = await submitAskFleet({ fleet, runId: 'run-123', goal: 'title\nbody\n', host: 'worker-b', why: 'HQ cpu 0', base: 'feature/base', seat: 'OP', correlation: 'req-123', append: (entry) => entries.push(entry) });
    expect(result.ok).toBe(true);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ runId: 'run-123', event: 'fleet-submitted', data: { substrate: 'fleet', host: 'worker-b', why: 'HQ cpu 0', correlation: 'req-123', workerId: expect.any(String) } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('harvest records the full result envelope, PR and head on the ask run exactly once', () => {
  const entries: RunLedgerEntry[] = [];
  const ledger = { load: () => entries, append: (entry: RunLedgerEntry) => { entries.push(entry); } };
  const envelope = { id: 'ask-run-123', state: 'done', summary: 'CHILD_RESULT ask-run-123 pr=42 head=abc123', workerId: 'w1', elapsedMs: 1234 };
  const row = { id: 'ask-run-123', askRunId: 'run-123' } as GoalRow;
  recordAskEnvelope('isolated', row, 'batch-1', 'worker-b', envelope, ledger);
  recordAskEnvelope('isolated', row, 'batch-1', 'worker-b', envelope, ledger);
  expect(entries).toMatchObject([{ runId: 'run-123', event: 'fleet-result', data: { host: 'worker-b', batch: 'batch-1', pr: 42, head: 'abc123', envelope } }]);
  expect(entries).toHaveLength(1);
});

test('HQ without a remote candidate refuses rather than running locally', () => {
  expect(planAskFleet({ requested: 'local', host, hqHost: 'hq-test', hqIdentity: 'hq', byHost: {}, policy })).toMatchObject({ substrate: 'fleet', host: null, why: expect.stringContaining('no other host') });
});

test('conductor places one ask batch and harvests its envelope into the originating run', async () => {
  const root = mkdtempSync('/tmp/ask-fleet-scene-');
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  try {
    const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'ask' });
    const entries: RunLedgerEntry[] = [];
    await submitAskFleet({ fleet, runId: 'run-scene', goal: 'verbatim\nbody\n', host: 'worker-b', why: 'HQ cpu 0', base: 'branch', seat: 'OP', correlation: 'correlation-1', append: e => entries.push(e) });
    let submitted: readonly BatchGoalRow[] = [];
    let batch = '';
    let batchOutput = '';
    const requests: FleetSpawnRequest[] = [];
    const childFleet = {
      async spawn(req: FleetSpawnRequest) { requests.push(req); return { ok: true, workerId: 'worker-1', driver: 'child-harness', selection: null }; },
      async collect() { return { workerId: 'worker-1', state: 'done', final: true, result: { ok: true, summary: `graph pr-opened · engine graph · run child-123 · pr https://github.com/example/repo/pull/42`, outputPr: 'example/repo#42' }, tail: null, cleanup: null }; },
      async stop() { return { ok: true, detail: 'stopped' }; },
    } as RunFleetBatchInput['fleet'];
    const seeds: unknown[] = [];
    const ports = {
      hosts: () => ['worker-b'], accountPin: () => ({ account: null, why: 'test' }),
      resolveAskedBase: (base: string) => { expect(base).toBe('branch'); return { ok: true, commit: '0123456789abcdef0123456789abcdef01234567' }; },
      seedRepair: (host: string, target: unknown) => { seeds.push({ host, target }); return { ok: true, base: '0123456789abcdef0123456789abcdef01234567' }; },
      launch: (_host: string, id: string, goals: readonly BatchGoalRow[]) => { batch = id; submitted = goals; return { ok: true, detail: 'started' }; },
      readBatch: () => batchOutput,
    } as unknown as ConductorPorts;
    const d = { dir, runId: 'conductor-test', now: new Date(), policy: loadFleetConductorPolicy(), ports };
    expect(nodePlace(d).outcome).toBe('placed');
    expect(seeds).toEqual([{ host: 'worker-b', target: { pr: 0, branch: 'branch', head: '0123456789abcdef0123456789abcdef01234567' } }]);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({ goal: 'verbatim\nbody\n', base: '0123456789abcdef0123456789abcdef01234567', seat: 'OP', correlation: 'correlation-1', askRunId: 'run-scene' });
    const goals = parseGoalsText(JSON.stringify(submitted));
    const result = await runFleetBatch({ goals: goals as RunFleetBatchInput['goals'], kind: 'child-harness', fleet: childFleet, host: { ...host, hostname: 'worker-b', load1: 0 }, policy, sleep: async () => {} });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ goal: 'verbatim\nbody\n', params: { base: '0123456789abcdef0123456789abcdef01234567', seat: 'OP', correlation: 'correlation-1', askRunId: 'run-scene' } });
    batchOutput = JSON.stringify(result);
    expect(nodeHarvest(d).outcome).toBe('ok');
    expect(loadRunLedger('run-scene', runLedgerDir(root))).toMatchObject([{ event: 'fleet-result', data: { batch, host: 'worker-b', childRunId: 'child-123', pr: 42, envelope: { outputPr: 'example/repo#42' } } }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a server that refuses the launch sends an asked goal to the next one · three refusals end it with the reason', async () => {
  const root = mkdtempSync('/tmp/ask-fleet-refuse-');
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  try {
    const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'ask' });
    await submitAskFleet({ fleet, runId: 'run-refused', goal: 'goal', host: 'worker-b', why: 'HQ cpu 0', append: () => {} });
    const hosts: string[] = [];
    const tick = (names: string[]) => {
      const ports = { hosts: () => names, accountPin: () => ({ account: null, why: 'test' }),
        launch: (host: string) => { hosts.push(host); return { ok: false, detail: 'connection refused' }; } } as unknown as ConductorPorts;
      nodePlace({ dir, runId: 'test', now: new Date(), policy: loadFleetConductorPolicy(), ports });
      return (Object.values(JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).goals)[0] as GoalRow).status;
    };
    expect([tick(['worker-b']), tick(['worker-c'])]).toEqual(['verified', 'verified']);
    expect(loadRunLedger('run-refused', runLedgerDir(root))).toBeNull();
    expect(tick(['worker-d'])).toBe('failed');
    expect(hosts).toEqual(['worker-b', 'worker-c', 'worker-d']);
    expect(loadRunLedger('run-refused', runLedgerDir(root))).toMatchObject([{ event: 'fleet-refused', data: { host: 'worker-d', reason: 'connection refused', next: 'check the base commit and ask again' } }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

/** The universe's resource facts declare the fixture as a conductor placement host (role hand) — the plan only names such hosts. */
function declareConductorHost(root: string, name: string): void {
  const ledgerPath = resourceLedgerPath(root);
  mkdirSync(join(root, 'resource-facts'), { recursive: true });
  writeFileSync(join(root, 'resource-facts', 'policy.json'), JSON.stringify({ hosts: { [name]: { health: 'healthy' } } }));
  expect(writeHost({ op: 'add', host: name, by: 'GUARDIAN', reason: 'test fixture', roles: ['hand'] }, { ledgerPath: resourceLedgerPath(root) }).result).toBe('applied');
  expect(writeHost({ op: 'set', host: name, by: 'GUARDIAN', reason: 'fixture ready', health: 'ready' }, { ledgerPath: resourceLedgerPath(root) }).result).toBe('applied');
  expect(liveWriteRows([{ host: name, row: { verdict: 'ready', at: new Date(Date.now() + 1000).toISOString(), failed: [], hqGeneration: 1 } }], ledgerPath)).toBe(1);
  expect(liveWriteRows([{ host: name, row: { verdict: 'ready', at: new Date().toISOString(), failed: [], hqGeneration: 1, probeHealthRevision: 2 } }], resourceLedgerPath(root))).toBe(1);
}

test('isolated CLI dry-run reports the candidate from the worker census', async () => {
  const root = mkdtempSync('/tmp/ask-fleet-cli-');
  try {
    writeFileSync(join(root, 'config.json'), '{}');
    writeFileSync(join(root, 'goal.md'), 'Example goal\n');
    const registry = new WorkerRegistryStore(join(root, 'nexus', 'worker-registry.sqlite'));
    try {
      registry.upsertHost({ name: 'worker-fixture' });
      registry.registerWorker({ id: 'fixture-worker', kind: 'pane-agent', host: 'worker-fixture' });
    } finally { registry.close(); }
    declareConductorHost(root, 'worker-fixture');
    const result = await simCli(['--config-dir', root, 'harness', 'ask', join(root, 'goal.md'), '--substrate', 'fleet', '--dry-run', '--json'], { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['harness', 'ask']], timeoutMs: 30000, env: { NODE_ENV: 'test' } });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ substrate: 'fleet', host: 'worker-fixture', why: expect.stringContaining('explicit fleet') });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 40000);

test('isolated CLI fleet submission writes one goal and its run ledger', async () => {
  const root = mkdtempSync('/tmp/ask-fleet-cli-submit-');
  try {
    writeFileSync(join(root, 'config.json'), '{}');
    // The door of `harness ask` reads the contract as the server's mission door will (START-REFUSAL-REACHES-HQ): a goal without one never leaves headquarters.
    const proof = { kind: 'sim' as const, ref: 'fleet/MISSION-WORKSPACE-DEPS', status: 'exists' as const };
    const goal = `Example goal\nwith original body\n\n${contractDocumentBlock({ contract: 'goal-contract@1', goal: 'EXAMPLE', sim: { device: 'fleet', status: 'exists' }, core: [{ id: 'C1', claim: 'the example is done', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'nothing is there', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'the example arrives', proof }] })}\n`;
    writeFileSync(join(root, 'goal.md'), goal);
    const registry = new WorkerRegistryStore(join(root, 'nexus', 'worker-registry.sqlite'));
    try {
      registry.upsertHost({ name: 'worker-fixture' });
      registry.registerWorker({ id: 'fixture-worker', kind: 'pane-agent', host: 'worker-fixture' });
    } finally { registry.close(); }
    declareConductorHost(root, 'worker-fixture');
    const refused = await simCli(['--config-dir', root, 'harness', 'ask', join(root, 'goal.md'), '--substrate', 'fleet', '--no-queue', '--child-llm-provider', 'example', '--child-llm-model', 'example'], { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['harness', 'ask']], timeoutMs: 30000, env: { NODE_ENV: 'test' } });
    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain('--child-llm-provider');
    expect(refused.stderr).toContain('--child-llm-model');
    const result = await simCli(['--config-dir', root, 'harness', 'ask', join(root, 'goal.md'), '--substrate', 'fleet', '--no-queue', '--base', 'fixture/missing-fu-main-97f4f7a2d33be2440bf1', '--seat', 'OP', '--correlation', 'request-42', '--json'], { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['harness', 'ask']], timeoutMs: 30000, env: { NODE_ENV: 'test' } });
    expect(result.exitCode).toBe(0);
    const output = JSON.parse(result.stdout.trim());
    const runId = output.runId as string;
    expect(typeof runId).toBe('string');
    expect(output.substrate).toBe('fleet');
    expect(output.host).toBe('worker-fixture');
    const rows = JSON.parse(readFileSync(join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'), 'utf8')).goals;
    expect(Object.values(rows)).toMatchObject([{ goal, base: 'fixture/missing-fu-main-97f4f7a2d33be2440bf1', seat: 'OP', correlation: 'request-42', askRunId: runId }]);
    expect(loadRunLedger(runId, runLedgerDir(root))).toMatchObject([
      ...(Object.values(rows).some((row: any) => row.base === 'feature/base') ? [
      { event: 'fleet-lint-unreadable', data: { substrate: 'fleet', correlation: 'request-42', reason: expect.stringContaining('feature/base not found') } },
      ] : [
        { event: 'fleet-lint-unreadable', data: { substrate: 'fleet', correlation: 'request-42', reason: expect.stringContaining('launch lint unreadable: fixture/missing-fu-main-97f4f7a2d33be2440bf1 not found') } },
      ]),
      { event: 'fleet-submitted', data: { substrate: 'fleet', host: 'worker-fixture' } },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 40000);
