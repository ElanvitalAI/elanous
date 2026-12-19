import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'bun:test';
import { activeResourceLeases, activeResourcePools, admitGuardianHostLease, beginResourceLease, declareResourcePool, endGuardianHostLease, endResourceLease, guardianHostLeaseRecords, heartbeatResourceLease, latestWarmPoolPodReceipts, readResourceLedger, recordLlmProxyCall, recordWarmPoolPodReceipt, replaceResourcePool, requestGuardianHostLease,
  reconcileResourceLeases, reapResourceLeaseIfCurrent, resourceMatrix, reassignResourcePools, type ResourceLease, type ResourceMeasurement } from './resource-ledger.js';
import { buildResourceLedgerSnapshot, collectResourceMeasurement, registerResourceLedgerCommands, type ResourceCommandRunner } from '../cli/resource-ledger-cli.js';
import { compactPolicyPath, compactResourceLedger, parseCompactPolicy } from './compact.js';
import { foldBrainFacts } from '../kit/brain-door/ledger.js';
import { capacityDoorActor } from '../kit/capacity-door/live.js';
import { projectHostReadiness } from './host-readiness.js';
import { Command } from 'commander';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const lease = (overrides: Partial<ResourceLease> = {}): ResourceLease => ({ id: 'fp_run001', fp: 'fp_run001', host: 'msb1', lane: 'ta',
  resources: { cpu: 2, memoryBytes: 1024 }, mission: { cell: 'TA-1' }, ttlMs: 1000,
  heartbeatAt: '2026-11-01T00:00:00.000Z', startedAt: '2026-11-01T00:00:00.000Z', ...overrides });

test('proxy usage survives a resource-ledger read without credential material', () => {
  const dir = mkdtempSync(join(tmpdir(), 'proxy-ledger-')); dirs.push(dir);
  const path = join(dir, 'events.jsonl');
  const event = { event: 'llm-proxy-call' as const, at: new Date().toISOString(), host: 'pod-a', seat: 'R-PROXY',
    purpose: 'review', pr: 42, model: 'gpt-6.1-terra', inputTokens: 12, outputTokens: 4,
    costUsd: 0, costBasis: 'subscription' as const, status: 'ok' as const };
  recordLlmProxyCall(event, path);
  expect(readResourceLedger(path)).toEqual([event]);
});

test('Guardian host leases persist policy, enforce admission, expire, and release in the Nexus ledger', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-host-lease-')); dirs.push(dir);
  const path = join(dir, 'events.jsonl');
  const now = new Date('2026-11-08T00:00:00.000Z');
  const gcpLease = requestGuardianHostLease({ requestId: 'tsc-run-1', runId: 'run-1', requestedBy: 'guardian', consumer: 'TSC-DIET',
    purpose: 'typecheck', host: 'gcp1', priority: 'P0', expiresAt: new Date(now.getTime() + 1_000).toISOString() }, now, path);
  expect(gcpLease.state).toBe('active');
  expect(admitGuardianHostLease({ leaseId: gcpLease.leaseId, host: 'gcp1', runId: 'run-1', consumer: 'TSC-DIET' }, now, path)).toBe(true);
  expect(readResourceLedger(path).some(event => event.event === 'guardian-host-lease-admitted'
    && event.leaseId === gcpLease.leaseId && event.host === 'gcp1' && event.runId === 'run-1')).toBe(true);
  expect(() => admitGuardianHostLease({ leaseId: '', host: '', runId: '', consumer: '' }, now, path))
    .toThrow('invalid Guardian host lease admission identity');
  expect(guardianHostLeaseRecords(readResourceLedger(path)).find(row => row.leaseId === gcpLease.leaseId)?.state).toBe('active');
  expect(requestGuardianHostLease({ requestId: 'other-run', runId: 'run-2', requestedBy: 'coordinator', consumer: 'remote-test',
    purpose: 'test', host: 'gcp1', priority: 'P1', expiresAt: new Date(now.getTime() + 1_000).toISOString() }, now, path))
    .toMatchObject({ state: 'denied', reason: 'exclusive-lease-conflict', alternatives: ['mshq', 'minih', 'aws1'] });
  expect(guardianHostLeaseRecords(readResourceLedger(path)).some(row => row.request.requestId === 'other-run')).toBe(true);
  const conflict = requestGuardianHostLease({ requestId: 'tsc-run-1', runId: 'run-spoof', requestedBy: 'guardian', consumer: 'TSC-DIET',
    purpose: 'typecheck', host: 'gcp1', priority: 'P0', expiresAt: new Date(now.getTime() + 1_000).toISOString() }, now, path);
  expect(conflict).toMatchObject({ state: 'denied', reason: 'request-id-conflict' });
  expect(guardianHostLeaseRecords(readResourceLedger(path)).find(row => row.leaseId === gcpLease.leaseId)?.state).toBe('active');
  expect(readResourceLedger(path).some(event => event.event === 'guardian-host-lease-conflict' && event.requestId === 'tsc-run-1')).toBe(true);
  expect(admitGuardianHostLease({ leaseId: gcpLease.leaseId, host: 'aws1', runId: 'run-1', consumer: 'TSC-DIET' }, now, path)).toBe(false);
  expect(guardianHostLeaseRecords(readResourceLedger(path)).find(row => row.request.requestId === 'tsc-run-1')?.state).toBe('active');
  expect(readResourceLedger(path).filter(event => event.event === 'guardian-host-lease-admission-denied').at(-1))
    .toMatchObject({ host: 'aws1', runId: 'run-1', consumer: 'TSC-DIET', reason: 'lease-owner-mismatch', alternatives: ['mshq', 'minih', 'aws1'] });
  expect(admitGuardianHostLease({ leaseId: 'guardian:missing', host: 'gcp1', runId: 'missing-run', consumer: 'other' }, now, path)).toBe(false);
  expect(readResourceLedger(path).filter(event => event.event === 'guardian-host-lease-admission-denied').at(-1))
    .toMatchObject({ leaseId: 'guardian:missing', host: 'gcp1', runId: 'missing-run', consumer: 'other', reason: 'lease-not-found', alternatives: ['mshq', 'minih', 'aws1'] });

  const next = new Date(now.getTime() + 2_000);
  const afterExpiry = requestGuardianHostLease({ requestId: 'tsc-run-2', runId: 'run-3', requestedBy: 'guardian', consumer: 'TSC-DIET',
    purpose: 'typecheck', host: 'gcp1', priority: 'P0', expiresAt: new Date(next.getTime() + 1_000).toISOString() }, next, path);
  expect(afterExpiry.state).toBe('active');
  expect(endGuardianHostLease(afterExpiry.leaseId, 'completed', next, path)).toBe(true);
  expect(endGuardianHostLease(afterExpiry.leaseId, 'duplicate', next, path)).toBe(false);
  expect(guardianHostLeaseRecords(readResourceLedger(path)).find(row => row.leaseId === afterExpiry.leaseId)?.state).toBe('released');
});

test('Guardian host leases reject unrelated work on the cut-only host and fail closed on expired admission', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-cut-host-lease-')); dirs.push(dir);
  const path = join(dir, 'events.jsonl');
  const now = new Date('2026-11-08T00:00:00.000Z');
  const unrelated = requestGuardianHostLease({ requestId: 'test-1', runId: 'run-1', requestedBy: 'coordinator', consumer: 'remote-test',
    purpose: 'test', host: 'msb1', priority: 'P1', expiresAt: new Date(now.getTime() + 1_000).toISOString() }, now, path);
  expect(unrelated).toMatchObject({ state: 'denied', reason: 'host-purpose-restricted', alternatives: ['mshq', 'minih', 'aws1'] });
  const cut = requestGuardianHostLease({ requestId: 'cut-1', runId: 'cut-run', requestedBy: 'release', consumer: 'release-gate',
    purpose: 'release-cut-gate', releaseVersion: '0.3.7', host: 'msb1', priority: 'P0',
    expiresAt: new Date(now.getTime() + 1_000).toISOString() }, now, path);
  expect(cut.state).toBe('active');
  expect(admitGuardianHostLease({ leaseId: cut.leaseId, host: 'msb1', runId: 'cut-run', consumer: 'release-gate' },
    new Date(now.getTime() + 2_000), path)).toBe(false);
  expect(guardianHostLeaseRecords(readResourceLedger(path)).find(row => row.leaseId === cut.leaseId))
    .toMatchObject({ state: 'expired', reason: 'lease-expired' });
});

test('Nexus resource ledger records per-Pod digest, runtime, skill, last job, and cleanup receipt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'resource-ledger-pod-receipt-')); dirs.push(dir);
  const path = join(dir, 'events.jsonl');
  const receipt = { purpose: 'ta' as const, host: 'aws1', podUid: 'pod-uid-1', digest: 'sha256:' + 'c'.repeat(64),
    runtime: 'bun-v1', environment: 'linux-amd64', skillPacks: [{ name: 'research', version: '2' }],
    lastJob: 'crawl-shard-1', cleanupResult: { state: 'unclean' as const, procedure: 'clean-v1',
      reason: 'host-disappeared', verifiedAt: '2026-11-02T00:00:00.000Z' } };
  recordWarmPoolPodReceipt(receipt, new Date('2026-11-02T00:00:01.000Z'), path);
  expect(latestWarmPoolPodReceipts(readResourceLedger(path))).toEqual([receipt]);
});

test('Nexus resource ledger retains validated pool declarations independently of host-local files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'resource-ledger-pools-')); dirs.push(dir);
  const path = join(dir, 'events.jsonl');
  const pool = { purpose: 'ta' as const, fanoutGroupId: 'ta-mesh-v1',
    members: [{ host: 'gcp1', count: 2, digest: 'sha256:' + 'a'.repeat(64), role: 'both' as const }],
    fanoutGroup: { shard: { kind: 'skill' as const, input: 'research-shard', result: 'citation-rows', fingerprint: 'runtime-env-skills' } },
    fingerprint: { runtime: 'bun-v1', environment: 'linux', skillPacks: [{ name: 'research', version: '2' }] }, cleanup: { procedure: 'clean-v1', verify: 'verify-v1' } };
  declareResourcePool(pool, new Date('2026-11-02T00:00:00Z'), path);
  expect(activeResourcePools(readResourceLedger(path))).toEqual([pool]);
  expect(activeResourceLeases(readResourceLedger(path))).toEqual([]);
});

test('HQ pool reassignment appends a new authoritative declaration and leaves prior ledger history intact', () => {
  const dir = mkdtempSync(join(tmpdir(), 'resource-ledger-reassign-')); dirs.push(dir);
  const path = join(dir, 'events.jsonl');
  const pool = { purpose: 'ta' as const, fanoutGroupId: 'hq-move-v1',
    members: [{ host: 'mbp', count: 2, digest: 'sha256:' + 'a'.repeat(64), role: 'both' as const }],
    fanoutGroup: { shard: { kind: 'skill' as const, input: 'move', result: 'moved', fingerprint: 'hq-move-v1' } },
    fingerprint: { runtime: 'bun', environment: 'sim', skillPacks: [] }, cleanup: { procedure: 'clean', verify: 'verified' } };
  declareResourcePool(pool, new Date('2026-11-09T00:00:00Z'), path);
  expect(reassignResourcePools('mbp', 'msb1', new Date('2026-11-09T00:01:00Z'), path)).toBe(1);
  expect(activeResourcePools(readResourceLedger(path))[0]?.members[0]?.host).toBe('msb1');
  expect(readResourceLedger(path)).toHaveLength(2);
});

test('pool digest rotation requires the exact previous declaration and preserves append-only history', () => {
  const dir = mkdtempSync(join(tmpdir(), 'resource-ledger-pool-rotate-')); dirs.push(dir);
  const path = join(dir, 'events.jsonl');
  const previous = { purpose: 'gate' as const, fanoutGroupId: 'gate-shards-0.3.11',
    members: [{ host: 'msb1', count: 80, digest: 'sha256:' + 'a'.repeat(64), role: 'executor' as const }],
    fanoutGroup: { shard: { kind: 'gate' as const, input: 'shard', result: 'receipt', fingerprint: 'cut' } },
    fingerprint: { runtime: 'bun', environment: 'gate-v1', skillPacks: [] },
    cleanup: { procedure: 'reset', verify: 'clean' } };
  const next = { ...previous, members: [{ ...previous.members[0]!, digest: 'sha256:' + 'b'.repeat(64) }] };
  expect(() => replaceResourcePool(next, previous, new Date('2026-11-11T00:00:00Z'), path))
    .toThrow('resource pool replacement target missing');
  declareResourcePool(previous, new Date('2026-11-11T00:00:00Z'), path);
  expect(replaceResourcePool(next, previous, new Date('2026-11-11T01:00:00Z'), path)).toBe(true);
  expect(replaceResourcePool(next, previous, new Date('2026-11-11T01:00:01Z'), path)).toBe(false);
  const staleExpected = { ...previous, members: [{ ...previous.members[0]!, digest: 'sha256:' + 'c'.repeat(64) }] };
  expect(() => replaceResourcePool(next, staleExpected, new Date('2026-11-11T01:00:01Z'), path))
    .toThrow('resource pool replacement stale');
  expect(() => replaceResourcePool(previous, previous, new Date('2026-11-11T01:00:02Z'), path))
    .toThrow('resource pool replacement stale');
  expect(activeResourcePools(readResourceLedger(path))).toEqual([next]);
  expect(readResourceLedger(path).filter(row => row.event === 'pool-declared')).toHaveLength(2);
});

test('lease C/U/D appends an auditable history and active view reflects terminal endRun', () => {
  const dir = mkdtempSync(join(tmpdir(), 'resource-ledger-')); dirs.push(dir);
  const path = join(dir, 'events.jsonl');
  const started = beginResourceLease({ fp: 'fp_run001', host: 'msb1', lane: 'ta', resources: { cpu: 2 }, mission: { cell: 'TA-1' }, ttlMs: 60_000, now: new Date('2026-11-01T00:00:00Z') }, path);
  heartbeatResourceLease(started.id, { cpu: 3 }, new Date('2026-11-01T00:00:10Z'), path);
  expect(activeResourceLeases(readResourceLedger(path))[0]).toMatchObject({ fp: 'fp_run001', resources: { cpu: 3 }, heartbeatAt: '2026-11-01T00:00:10.000Z' });
  endResourceLease(started.id, 'completed', 'self', new Date('2026-11-01T00:00:20Z'), path);
  expect(activeResourceLeases(readResourceLedger(path))).toEqual([]);
  expect(readResourceLedger(path).map(row => row.event)).toEqual(['lease-created', 'lease-heartbeat', 'lease-ended']);
  expect(readResourceLedger(path)[2]).toMatchObject({ event: 'lease-ended', reason: 'completed', stoppedBy: 'self' });
});

test('machine disappearance is recorded as a distinct lease-reap reason', () => {
  const dir = mkdtempSync(join(tmpdir(), 'resource-ledger-disappeared-')); dirs.push(dir);
  const path = join(dir, 'events.jsonl');
  const started = beginResourceLease({ fp: 'fp_disappeared', host: 'gcp1', lane: 'warm',
    resources: { pods: 1 }, mission: { cell: 'warm-pool' }, ttlMs: 60_000,
    now: new Date('2026-11-02T00:00:00.000Z') }, path);
  const expiresAt = Date.parse(started.heartbeatAt) + started.ttlMs;
  expect(reapResourceLeaseIfCurrent({ id: started.id, expectedHeartbeatAt: started.heartbeatAt,
    expectedExpiresAtMs: expiresAt, observedAtMs: Date.parse(started.heartbeatAt) - 1, reason: 'machine-disappeared' }, path)).toBe(false);
  expect(reapResourceLeaseIfCurrent({ id: started.id, expectedHeartbeatAt: started.heartbeatAt,
    expectedExpiresAtMs: expiresAt, observedAtMs: Date.parse(started.heartbeatAt) + 1, reason: 'machine-disappeared' }, path)).toBe(true);
  expect(readResourceLedger(path).at(-1)).toMatchObject({ event: 'lease-reaped', reason: 'machine-disappeared' });
});

test('reconcile reaps only the exact expired heartbeat version under the ledger lock', () => {
  const dir = mkdtempSync(join(tmpdir(), 'resource-ledger-reap-')); dirs.push(dir);
  const path = join(dir, 'events.jsonl');
  const started = beginResourceLease({ fp: 'fp_run001', host: 'aws2', lane: 'gate', resources: {}, mission: {}, ttlMs: 1_000,
    now: new Date('2026-11-01T00:00:00.000Z') }, path);
  const firstExpiry = Date.parse(started.heartbeatAt) + started.ttlMs;
  heartbeatResourceLease(started.id, undefined, new Date(firstExpiry + 1), path);
  expect(reapResourceLeaseIfCurrent({ id: started.id, expectedHeartbeatAt: started.heartbeatAt,
    expectedExpiresAtMs: firstExpiry, observedAtMs: firstExpiry + 2 }, path)).toBe(false);
  const current = activeResourceLeases(readResourceLedger(path))[0]!;
  const currentExpiry = Date.parse(current.heartbeatAt) + current.ttlMs;
  expect(reapResourceLeaseIfCurrent({ id: current.id, expectedHeartbeatAt: current.heartbeatAt,
    expectedExpiresAtMs: currentExpiry, observedAtMs: currentExpiry }, path)).toBe(true);
  expect(activeResourceLeases(readResourceLedger(path))).toEqual([]);
  expect(readResourceLedger(path).at(-1)).toMatchObject({ event: 'lease-reaped', id: started.id,
    expectedHeartbeatAt: current.heartbeatAt, expectedExpiresAt: new Date(currentExpiry).toISOString(),
    observedAt: new Date(currentExpiry).toISOString(), reason: 'expired-and-absent' });
});

test('reconcile reports stale, reaped-candidate, orphan and drift without mutating the ledger', () => {
  const stale = lease();
  const measured: ResourceMeasurement = { host: 'msb1', observedAt: '2026-11-01T00:01:00Z',
    pods: [{ id: 'ns/untracked', lane: 'gate', managed: true, phase: 'Running' }], processes: [], errors: [] };
  const findings = reconcileResourceLeases({ leases: [stale], measurements: [measured], now: new Date('2026-11-01T00:01:00Z') });
  expect(findings.map(row => row.kind)).toEqual(['stale', 'reaped-candidate', 'orphan']);
  expect(findings.every(row => row.action === 'report-only')).toBe(true);
  const drift = reconcileResourceLeases({ leases: [lease({ heartbeatAt: '2026-11-01T00:00:59Z', ttlMs: 60_000 })],
    measurements: [{ ...measured, pods: [{ id: 'ns/p', fp: 'fp_run001', lane: 'gate', mission: 'OTHER', phase: 'Running' }] }], now: new Date('2026-11-01T00:01:00Z') });
  expect(drift.map(row => row.kind)).toEqual(['drift']);
});

test('fake kubectl and ps output feeds host-by-lane matrix and dry-run report', async () => {
  const calls: string[] = [];
  const run = (command: string, args: string[], host?: string) => {
    calls.push(`${command}:${host ?? 'local'}:${args.join(' ')}`);
    if (command === 'kubectl' && args.includes('nodes')) return { status: 0, stdout: JSON.stringify({ items: [{ metadata: { name: 'msb1' } }] }), stderr: '' };
    if (command === 'kubectl') return { status: 0, stdout: JSON.stringify({ items: [
      { metadata: { namespace: 'ta', name: 'child', labels: { 'elanous.ai/fp': 'fp_run001', 'elanous.ai/lane': 'ta', 'elanous.ai/cell': 'TA-1' } }, status: { phase: 'Running' }, spec: { nodeName: 'msb1', containers: [{ resources: { requests: { cpu: '2', memory: '1Gi' } } }] } },
      { metadata: { namespace: 'ta', name: 'orphan', labels: { 'elanous.substrate': 'pod' } }, status: { phase: 'Pending' }, spec: { nodeName: 'msb1', containers: [] } },
    ] }), stderr: '' };
    return { status: 0, stdout: '101 1 bun bin/elanous.mjs harness say fp_run001\n202 1 node worker\n303 1 bun elanous-job\n', stderr: '' };
  };
  const measured = collectResourceMeasurement('msb1', 'pool-msb1', run, new Date('2026-11-01T00:01:00Z'));
  expect(calls).toEqual(['kubectl:local:--context pool-msb1 get pods -A -o json', 'ps:msb1:-eo pid=,ppid=,args=', 'kubectl:local:--context pool-msb1 get nodes -o json']);
  expect(measured).toMatchObject({ pods: [{ fp: 'fp_run001', lane: 'ta', phase: 'Running', cpu: 2, memoryBytes: 1024 ** 3 }, { phase: 'Pending' }], processes: [{ fp: 'fp_run001' }, {}], errors: [] });
  const matrix = resourceMatrix({ hosts: [{ host: 'msb1', capacity: { ta: 4 } }], leases: [lease({ resources: { cpu: 2, memoryBytes: 1024 ** 3 }, heartbeatAt: '2026-11-01T00:00:59Z', ttlMs: 60_000 })], measurements: [measured] });
  expect(matrix.find(row => row.lane === 'ta')).toMatchObject({ capacity: 4, leases: 1, measuredPods: 1, measuredProcesses: 1, unknownProcesses: 1, deltaLeasesVsPods: 0, observedPodCpuRequests: 2, observedPodMemoryRequestsBytes: 1024 ** 3, deltaCpuRequests: 0, deltaMemoryRequestsBytes: 0 });
  expect(matrix).toHaveLength(7);

  const root = new Command(); const resources = root.command('resources');
  registerResourceLedgerCommands(resources, { events: () => [{ event: 'lease-created', at: '2026-11-01T00:00:00Z', lease: lease({ heartbeatAt: '2026-11-01T00:00:00Z' }) }],
    hosts: () => [{ host: 'msb1', context: 'pool-msb1', capacity: { ta: 4 } }], run, now: () => new Date('2026-11-01T00:01:00Z') });
  const output: string[] = []; const original = console.log; console.log = (line?: unknown) => { output.push(String(line)); };
  try { await root.parseAsync(['node', 'eln', 'resources', 'reconcile', '--dry-run', '--json']); }
  finally { console.log = original; }
  const report = JSON.parse(output[0]!);
  expect(report).toMatchObject({ mode: 'dry-run', unknownProcessCount: 1, mutations: [], findings: expect.arrayContaining([expect.objectContaining({ kind: 'stale', action: 'report-only' }), expect.objectContaining({ kind: 'orphan', action: 'report-only' })]) });
  expect(calls.some(call => call.startsWith('kubectl:'))).toBe(true);
});

test('unavailable kubectl or ps is unknown, never an empty healthy measurement', () => {
  const measured = collectResourceMeasurement('msb1', 'pool-msb1', () => ({ status: 1, stdout: '', stderr: 'offline' }));
  expect(measured).toMatchObject({ pods: [], processes: [], errors: ['kubectl: offline', 'ps: offline'] });
  expect(resourceMatrix({ hosts: [{ host: 'msb1' }], leases: [], measurements: [measured] })[0]).toMatchObject({ measuredPods: null, measuredProcesses: null, deltaLeasesVsPods: null });
  expect(reconcileResourceLeases({ leases: [lease()], measurements: [measured], now: new Date('2026-11-01T00:01:00Z') }).map(row => row.kind)).toEqual(['stale', 'measurement-unavailable']);
});

test('a parent host without a kube context is measured through its remote kubectl and ps', () => {
  const calls: string[] = [];
  const measured = collectResourceMeasurement('gcp1', undefined, (command, args, host) => {
    calls.push(`${command}@${host}:${args.join(' ')}`);
    return command === 'kubectl'
      ? { status: 0, stdout: args.includes('nodes') ? '{"items":[{"metadata":{"name":"gcp1"}}]}' : '{"items":[]}', stderr: '' }
      : { status: 0, stdout: '', stderr: '' };
  });
  expect(calls).toEqual(['kubectl@gcp1:get pods -A -o json', 'ps@gcp1:-eo pid=,ppid=,args=', 'kubectl@gcp1:get nodes -o json']);
  expect(measured.errors).toEqual([]);
});

test('shared kube contexts are unknown per host and spawn failures remain measurement errors', () => {
  const calls: string[] = [];
  const snapshot = buildResourceLedgerSnapshot({
    events: () => [], hosts: () => [{ host: 'gcp1', context: 'shared' }, { host: 'gcp2', context: 'shared' }],
    run: (command, args, host) => { calls.push(`${command}:${host ?? 'local'}`); return { status: 0, stdout: command === 'kubectl' ? '{"items":[]}' : '', stderr: '' }; },
    now: () => new Date('2026-11-01T00:00:00Z'),
  });
  expect(calls.filter(call => call.startsWith('kubectl'))).toEqual([]);
  expect(snapshot.measurements.every(row => row.errors.some(error => error.includes('shared kube context')))).toBe(true);
  const spawnFailure = collectResourceMeasurement('offline', undefined,
    (() => ({ status: null, stdout: '', stderr: null as unknown as string })) as ResourceCommandRunner);
  expect(spawnFailure.errors).toEqual(['kubectl: exit unknown', 'ps: exit unknown']);
  const missingBinaries = mkdtempSync(join(tmpdir(), 'resource-ledger-empty-path-')); dirs.push(missingBinaries);
  const oldPath = process.env.PATH;
  process.env.PATH = missingBinaries;
  try {
    const actualSpawnFailure = collectResourceMeasurement('offline', undefined, undefined, new Date('2026-11-01T00:00:00Z'));
    expect(actualSpawnFailure.errors).toEqual(['kubectl: exit unknown', 'ps: exit unknown']);
  } finally { if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath; }
});

test('Kubernetes decimal memory suffixes are measured in SI bytes', () => {
  const measured = collectResourceMeasurement('gcp1', undefined, (command, args) => command === 'kubectl'
    ? { status: 0, stdout: args.includes('nodes') ? '{"items":[{"metadata":{"name":"gcp1"}}]}' : JSON.stringify({ items: ['1G', '500M', '1e3', '1Pi', '500m', '.5Gi', '1.', '2Z'].map((memory, index) => ({ metadata: { name: `decimal-memory-${index}` }, spec: { nodeName: 'gcp1', containers: [{ resources: { requests: { memory } } }] } })) }), stderr: '' }
    : { status: 0, stdout: '', stderr: '' });
  expect(measured.pods.map(pod => pod.memoryBytes)).toEqual([1_000_000_000, 500_000_000, 1_000, 1024 ** 5, 0.5, 0.5 * 1024 ** 3, 1, undefined]);
  expect(measured.pods[7]?.memoryUnknown).toBe(true);
  expect(measured.errors).toContain('kubectl: unsupported memory quantity preserved as unknown');
});

test('multiple nodes in one context make Pod host attribution unknown', () => {
  const measured = collectResourceMeasurement('gcp1', 'pool-gcp', (command, args) => command === 'kubectl'
    ? { status: 0, stdout: args.includes('nodes')
      ? '{"items":[{"metadata":{"name":"node-a"}},{"metadata":{"name":"node-b"}}]}'
      : '{"items":[{"metadata":{"name":"p"},"spec":{"nodeName":"node-a","containers":[]}}]}', stderr: '' }
    : { status: 0, stdout: '', stderr: '' });
  expect(measured.errors).toContain('kubectl nodes: context spans 2 nodes; host=unknown');
  expect(measured.pods[0]).toMatchObject({ host: 'unknown', managed: false });
});

test('lane and mission filters scope leases and measured objects together while preserving unknown Pods', () => {
  const otherLease = lease({ id: 'fp_gate01', fp: 'fp_gate01', lane: 'gate', mission: { cell: 'OTHER' } });
  const snapshot = buildResourceLedgerSnapshot({
    events: () => [lease(), otherLease].map(row => ({ event: 'lease-created' as const, at: row.startedAt, lease: row })),
    hosts: () => [{ host: 'msb1', context: 'pool-msb1' }], now: () => new Date('2026-11-01T00:00:05Z'),
    run: (command, args) => command === 'kubectl'
      ? { status: 0, stdout: args.includes('nodes') ? '{"items":[{"metadata":{"name":"msb1"}}]}' : JSON.stringify({ items: [
        { metadata: { name: 'ta', labels: { 'elanous.ai/fp': 'fp_run001', 'elanous.ai/lane': 'ta', 'elanous.ai/cell': 'TA-1' } }, spec: { nodeName: 'msb1', containers: [] } },
        { metadata: { name: 'gate', labels: { 'elanous.ai/fp': 'fp_gate01', 'elanous.ai/lane': 'gate', 'elanous.ai/cell': 'OTHER' } }, spec: { nodeName: 'msb1', containers: [] } },
        { metadata: { name: 'unlabeled', labels: { 'elanous.substrate': 'pod' } }, spec: { nodeName: 'msb1', containers: [] } },
      ] }), stderr: '' }
      : { status: 0, stdout: '1 0 bun elanous fp_run001\n2 0 bun elanous fp_gate01\n', stderr: '' },
  }, { lane: 'ta', mission: 'TA-1' });
  expect(snapshot.leases.map(row => row.fp)).toEqual(['fp_run001']);
  expect(snapshot.matrix.map(row => row.lane)).toEqual(['ta']);
  expect(snapshot.matrix[0]).toMatchObject({ leases: 1, measuredPods: 1, unknownPods: 1 });
  expect(snapshot.findings.some(row => row.kind === 'orphan')).toBe(false);
});

test('ps failure reports unknown process count as null and status unmeasured', async () => {
  const root = new Command(); const resources = root.command('resources');
  registerResourceLedgerCommands(resources, { events: () => [], hosts: () => [{ host: 'gcp1', context: 'pool-gcp1' }],
    run: (command, args) => command === 'kubectl'
      ? { status: 0, stdout: args.includes('nodes') ? '{"items":[{"metadata":{"name":"gcp1"}}]}' : '{"items":[]}', stderr: '' }
      : { status: 1, stdout: '', stderr: 'ps offline' }, now: () => new Date('2026-11-01T00:00:00Z') });
  const output: string[] = []; const original = console.log; console.log = (line?: unknown) => { output.push(String(line)); };
  try { await root.parseAsync(['node', 'eln', 'resources', 'reconcile', '--dry-run', '--json']); }
  finally { console.log = original; }
  expect(JSON.parse(output[0]!)).toMatchObject({ unknownProcessCount: null, unknownProcessStatus: 'unmeasured' });
});

test('compaction preserves brain suffix, readiness on delayed delivery, decision boundary and door receipt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-retention-')); dirs.push(dir);
  const path = join(dir, 'events.jsonl');
  const policy = parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8'));
  const now = new Date('2026-12-19T00:00:00Z');
  const cut = now.getTime() - policy.retainHours['res-decision'] * 3_600_000;
  const at = new Date(cut - 1).toISOString();
  const boundary = new Date(cut).toISOString();
  const host = lease().host;
  const brain = { event: 'brain-observed', by: 'OP', host, at, provider: 'sim' };
  const row = { source: 'guardian', action: 'request', host, decision: 'allow', rule: 'check', policyVersion: 'test' };
  const heartbeat = { host, sshAvailable: true, maintenance: false, gateProtected: false, tools: {} };
  const history = [
    { ...brain, fact: 'signin', signedIn: true }, { ...brain, fact: 'ok' }, { ...brain, fact: 'ok' },
    ...Array.from({ length: policy.brainFailureSuffix + 1 }, (_, i) => ({ ...brain, fact: 'fail', class: 'retry', error: String(i) })),
    { event: 'res-decision', at, row }, { event: 'res-decision', at: boundary, row },
    { event: 'res-decision', at, row: { ...row, actor: capacityDoorActor, ref: 'receipt' } },
    { event: 'host-readiness-heartbeat', at: boundary, heartbeat: { ...heartbeat, at: boundary, maintenance: true } },
    { event: 'host-readiness-heartbeat', at, heartbeat: { ...heartbeat, at } },
  ];
  writeFileSync(path, history.map(e => JSON.stringify(e) + '\n').join(''));
  const snapshot = () => {
    const events = readResourceLedger(path);
    return { book: foldBrainFacts(events.filter(e => e.event === 'brain-observed')), ready: projectHostReadiness(events, now) };
  };
  const before = snapshot();
  const report = compactResourceLedger(path, { ...policy, minBytes: 0 }, now);
  expect(report.movedRows).toBe(4);
  expect(snapshot()).toEqual(before);
  expect(readResourceLedger(path).filter(e => e.event === 'res-decision').map(e => e.row.ref ?? e.at)).toEqual([boundary, 'receipt']);
  expect(readFileSync(report.segment!, 'utf8')).toContain(JSON.stringify({ event: 'res-decision', at, row }));
});
