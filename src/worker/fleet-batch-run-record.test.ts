import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../instance/test-write-guard.js';
import { loadRunLedger } from '../self-implement/run-ledger.js';
import { loadFleetBatchPolicy, runFleetBatch, type BatchRemoteDispatch, type RunFleetBatchInput } from './fleet-batch.js';
import { acceptBatchDispatch, batchDispatchEnv, withRemoteBatchRunRecord } from './fleet-batch-run-record.js';
import { debug } from '../debug/log.js';

// CHILD-HARNESS-BATCH-REMOTE-SPAWN-8 — the placed `eln fleet batch` path (runFleetBatch → remote.run) leaves one
// remote-batch-run row per remote attempt. Only the SSH boundary (BatchRemoteDispatch) is a stand-in.

const runId = 'batch-4242-mq1z';
let ledgerDir = '';
beforeEach(() => {
  // Mission TMPDIR can live under the production root, where test ledger writes are refused.
  const base = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  ledgerDir = mkdtempSync(join(base, 'fleet-batch-run-record-'));
});
afterEach(() => { rmSync(ledgerDir, { recursive: true, force: true }); });

const hqFleet: RunFleetBatchInput['fleet'] = {
  async spawn() { throw new Error('HQ must never spawn'); },
  async collect() { throw new Error('HQ must never collect'); },
  async stop() { throw new Error('HQ must never stop a local child'); },
};

/** The SSH boundary: `lost` hosts drop the connection, `thrown` hosts fail the transport, the rest return a receipt. */
function sshBoundary(behaviour: { lost?: readonly string[]; thrown?: readonly string[] } = {}): BatchRemoteDispatch {
  return {
    leaseMs: 1,
    async ready() { return true; },
    async run(host, goal) {
      if (behaviour.lost?.includes(host)) return { state: 'lost', detail: 'worker connection closed' };
      if (behaviour.thrown?.includes(host)) throw new Error('ssh transport failed');
      return { state: 'finished', envelope: { id: goal.id!, goal: goal.goal, lane: 'lane:g1', workerId: 'child-1', state: 'done', summary: 'Completed', left: [] } };
    },
  };
}

function placedBatch(remote: BatchRemoteDispatch) {
  return runFleetBatch({
    goals: [{ goal: 'Build feature' }], kind: 'child-harness', fleet: hqFleet, remote,
    host: { hostname: 'hq', totalRamMb: 4096, freeRamMb: 0, cpus: 4, load1: 4 }, hqHost: 'hq', hqIdentity: 'hq',
    byHost: { 'worker-a': { idle: 3, working: 0 }, 'worker-b': { idle: 2, working: 0 } },
    eligibleRemoteHosts: ['worker-a', 'worker-b'],
    policy: loadFleetBatchPolicy(),
    sleep: async () => {},
  });
}

const rows = () => (loadRunLedger(runId, ledgerDir) ?? []).map(({ runId: id, event, data }) => ({ runId: id, event, data }));

test('a placed batch run records its run id, originating host and distinct execution host', async () => {
  const records: unknown[] = [];
  const result = await placedBatch(withRemoteBatchRunRecord(sshBoundary(), { runId, originHost: 'hq', ledgerDir, onRecord: (r) => records.push(r) }));
  expect(result.plan.placement).toMatchObject({ mode: 'placed', host: 'worker-a' });
  expect(result.envelopes.map((e) => [e.state, e.summary])).toEqual([['done', 'worker-a: Completed']]);
  const lease = rows()[0]!.data.lease;
  expect(lease).toMatch(/^[0-9a-f-]{36}$/);
  expect(rows()).toEqual([{
    runId: 'batch-4242-mq1z', event: 'remote-batch-run',
    data: { runId: 'batch-4242-mq1z', originHost: 'hq', executionHost: 'worker-a', goalId: 'g1', state: 'finished', lease, path: 'fleet-batch' },
  }]);
  expect(records).toEqual([{ runId: 'batch-4242-mq1z', originHost: 'hq', executionHost: 'worker-a', goalId: 'g1', state: 'finished', lease, path: 'fleet-batch' }]);
});

test('the worker and HQ record the same distinct lease for each remote attempt', async () => {
  const workerRows: string[] = [];
  const remote: BatchRemoteDispatch = {
    leaseMs: 1,
    async ready() { return true; },
    async run(host, goal, _signal, _renew, _onActivity, lease) {
      expect(lease).toBeDefined();
      acceptBatchDispatch({ hqIdentity: 'unknown' }, { env: {
        [batchDispatchEnv.dispatched]: '1', [batchDispatchEnv.run]: runId, [batchDispatchEnv.lease]: lease!,
      }, executionHost: host, goalIds: [goal.id!], ledgerDir });
      workerRows.push(lease!);
      return host === 'worker-a' ? { state: 'lost', detail: 'connection closed' } :
        { state: 'finished', envelope: { id: goal.id!, goal: goal.goal, lane: '', workerId: 'w', state: 'done', summary: 'Completed', left: [] } };
    },
  };
  await placedBatch(withRemoteBatchRunRecord(remote, { runId, originHost: 'hq', ledgerDir }));
  const all = rows();
  const workers = all.filter(row => row.event === 'dispatched-batch-run');
  const hq = all.filter(row => row.event === 'remote-batch-run');
  expect(workers.length).toBe(2);
  expect(hq.length).toBe(2);
  expect(hq.map(row => row.data.lease)).toEqual(workerRows);
  expect(workers.map(row => row.data.lease)).toEqual(workerRows);
  expect(workerRows[0]).not.toBe(workerRows[1]);
});

test('recording forwards activity and the same explicit lease to the remote attempt', async () => {
  let activity = 0;
  let seenLease: string | undefined;
  const remote: BatchRemoteDispatch = {
    leaseMs: 1,
    async ready() { return true; },
    async run(_host, _goal, _signal, _renew, onActivity, lease) {
      seenLease = lease;
      onActivity?.();
      return { state: 'lost', detail: 'connection closed' };
    },
  };
  const wrapped = withRemoteBatchRunRecord(remote, { runId, originHost: 'hq', ledgerDir });
  const result = await wrapped.run('worker-a', { id: 'g1', goal: 'Build' }, undefined, undefined, () => { activity++; }, 'attempt-fixed');
  expect(result).toEqual({ state: 'lost', detail: 'connection closed' });
  expect(activity).toBe(1);
  expect(seenLease).toBe('attempt-fixed');
  expect(rows()[0]!.data.lease).toBe('attempt-fixed');
});

test('a lost attempt and its redispatch leave one row per execution host', async () => {
  const result = await placedBatch(withRemoteBatchRunRecord(sshBoundary({ lost: ['worker-a'] }), { runId, originHost: 'hq', ledgerDir }));
  expect(result.envelopes.map((e) => [e.state, e.summary]))
    .toEqual([['done', 'worker-a lease expired: worker connection closed · worker-b: Completed']]);
  expect(rows().map((r) => [r.data.executionHost, r.data.state, r.data.originHost])).toEqual([
    ['worker-a', 'lost', 'hq'],
    ['worker-b', 'finished', 'hq'],
  ]);
});

test('a thrown transport is recorded as lost and still reaches the batch as a lost attempt', async () => {
  const result = await placedBatch(withRemoteBatchRunRecord(sshBoundary({ thrown: ['worker-a'] }), { runId, originHost: 'hq', ledgerDir }));
  expect(result.envelopes.map((e) => [e.state, e.summary]))
    .toEqual([['done', 'worker-a lease expired: ssh transport failed · worker-b: Completed']]);
  expect(rows().map((r) => [r.data.executionHost, r.data.state])).toEqual([['worker-a', 'lost'], ['worker-b', 'finished']]);
});

test('a same-host run or a refused ledger write records nothing and leaves the batch result unchanged', async () => {
  const sameHost = await placedBatch(withRemoteBatchRunRecord(sshBoundary(), { runId, originHost: ' WORKER-A ', ledgerDir }));
  expect(sameHost.envelopes.map((e) => [e.state, e.summary])).toEqual([['done', 'worker-a: Completed']]);
  expect(loadRunLedger(runId, ledgerDir)).toBeNull();

  const notADirectory = join(ledgerDir, 'ledger-is-a-file');
  writeFileSync(notADirectory, 'occupied\n');
  const refused = await placedBatch(withRemoteBatchRunRecord(sshBoundary(), { runId, originHost: 'hq', ledgerDir: notADirectory }));
  expect(refused.envelopes.map((e) => [e.state, e.summary])).toEqual([['done', 'worker-a: Completed']]);
});

// FLEET-BATCH-REMOTE-PLACEMENT r2 — the worker half: signal ⊕ HQ run id lifts «unknown» to «other» and leaves one row under
// HQ's run id; a worker that is the HQ or a signal without a run id keeps its identity. Every call is one debug line.
test('a dispatched worker honors signal ⊕ run id, ignores it on the HQ or without a run id, and logs each decision', () => {
  const lines: unknown[] = [];
  const unregister = debug.registerSink({ name: 'dispatch-signal-test', emit: (e) => {
    if (e.category === 'fleet-batch' && e.event === 'dispatch-signal') lines.push((e.data as { decision: string }).decision);
  } });
  try {
    const signal = { [batchDispatchEnv.dispatched]: '1', [batchDispatchEnv.run]: runId, [batchDispatchEnv.lease]: 'attempt-1' };
    const accept = (hqIdentity: 'unknown' | 'hq', env: Record<string, string>) => {
      const r = acceptBatchDispatch({ hqIdentity, hqHost: 'hq-alias' }, { env, executionHost: 'worker-a', goalIds: ['g1'], ledgerDir });
      return [r.decision, r.honored, r.identity.hqIdentity];
    };
    expect(accept('unknown', signal)).toEqual(['honored', true, 'other']);
    expect(accept('unknown', {})).toEqual(['absent', false, 'unknown']);
    expect(accept('hq', signal)).toEqual(['ignored-hq', false, 'hq']);
    expect(accept('unknown', { [batchDispatchEnv.dispatched]: '1', [batchDispatchEnv.lease]: 'attempt-1' })).toEqual(['ignored-no-run', false, 'unknown']);
    expect(rows()).toEqual([{ runId, event: 'dispatched-batch-run',
      data: { runId, lease: 'attempt-1', executionHost: 'worker-a', goalIds: ['g1'], path: 'fleet-batch' } }]);
    expect(lines).toEqual(['honored', 'absent', 'ignored-hq', 'ignored-no-run']);
  } finally { unregister(); }
});
