import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyPodDiedCause, handlePodDiedByCause, readPodDiedCause, recordPodDiedStop } from '../../../self-implement/pod-died-cause.js';
import type { RunLedgerEntry } from '../../../self-implement/run-ledger.js';
import { readRunStopRecord } from '../../../self-implement/run-stop.js';
import type { SimWorldScenarioContext } from '../types.js';
import { implPodDiedCauseScene } from './impl-pod-died-cause.js';

test('pod-died records termination cause (signal, rc, limit) in run ledger and handles each cause', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'impl-pod-died-cause-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  try {
    const ctx = {
      universeRoot,
      recorder: {
        event(kind: string, data: unknown) { events.push({ kind, data }); },
      },
    } as SimWorldScenarioContext;
    expect(await implPodDiedCauseScene.run(ctx)).toEqual({ ok: true });
    expect(events.filter((e) => e.kind === 'fleet.impl-pod-died-cause').map((e) => e.data)).toMatchObject([
      { label: 'signal-sigterm', stopClass: 'pod-died', terminationCause: { kind: 'signal', signal: 'SIGTERM' }, action: 'retry-after-signal', requeueWithoutAttempt: true },
      { label: 'nonzero-rc', stopClass: 'pod-died', terminationCause: { kind: 'rc', rc: 2 }, action: 'inspect-child-failure', requeueWithoutAttempt: false },
      { label: 'limit-memory', stopClass: 'pod-died', terminationCause: { kind: 'limit', limit: 'memory', signal: 'SIGKILL' }, action: 'retry-higher-memory', requeueWithoutAttempt: true },
      { label: 'limit-time', stopClass: 'pod-died', terminationCause: { kind: 'limit', limit: 'time', signal: 'SIGTERM' }, action: 'salvage-and-split', requeueWithoutAttempt: false },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('classifyPodDiedCause and handlePodDiedByCause distinguish signal, rc, memory/time limit, and unknown; recordPodDiedStop round-trips', () => {
  const oom = classifyPodDiedCause({ oomKilled: true, signal: 'SIGKILL', rc: 137 });
  const timeout = classifyPodDiedCause({ deadlineExceeded: true, signal: 'SIGTERM', rc: 143 });
  const sig = classifyPodDiedCause({ signal: 'SIGTERM' });
  const crashSig = classifyPodDiedCause({ signal: 'SIGSEGV' });
  const rc = classifyPodDiedCause({ rc: 33 });
  const unknown = classifyPodDiedCause({});

  expect(oom).toEqual({ kind: 'limit', limit: 'memory', signal: 'SIGKILL', rc: 137 });
  expect(timeout).toEqual({ kind: 'limit', limit: 'time', signal: 'SIGTERM', rc: 143 });
  expect(sig).toEqual({ kind: 'signal', signal: 'SIGTERM' });
  expect(crashSig).toEqual({ kind: 'signal', signal: 'SIGSEGV' });
  expect(rc).toEqual({ kind: 'rc', rc: 33 });
  expect(unknown).toEqual({ kind: 'unknown' });

  expect(handlePodDiedByCause(oom)).toMatchObject({ action: 'retry-higher-memory', requeueWithoutAttempt: true });
  expect(handlePodDiedByCause(timeout)).toMatchObject({ action: 'salvage-and-split', requeueWithoutAttempt: false });
  expect(handlePodDiedByCause(sig)).toMatchObject({ action: 'retry-after-signal', requeueWithoutAttempt: true });
  expect(handlePodDiedByCause(crashSig)).toMatchObject({ action: 'inspect-child-failure', requeueWithoutAttempt: false });
  expect(handlePodDiedByCause(rc)).toMatchObject({ action: 'inspect-child-failure', requeueWithoutAttempt: false });
  expect(handlePodDiedByCause(unknown)).toMatchObject({ action: 'needs-owner', requeueWithoutAttempt: false });

  const entries: RunLedgerEntry[] = [];
  const entry = recordPodDiedStop({
    runId: 'run-pod-died-cause-test',
    class: 'pod-died',
    site: 'fleet-child-harness',
    cause: 'capsule child terminated (signal:SIGTERM)',
    evidenceRef: 'run-ledger:run-pod-died-cause-test:stop',
    nextMove: 'Salvage and retry',
    terminationCause: { kind: 'signal', signal: 'SIGTERM' },
  }, (row) => { entries.push(row); });
  expect(entries).toHaveLength(1);
  expect(readRunStopRecord(entry)?.class).toBe('pod-died');
  expect(readPodDiedCause(entry)).toEqual({ kind: 'signal', signal: 'SIGTERM' });
});
