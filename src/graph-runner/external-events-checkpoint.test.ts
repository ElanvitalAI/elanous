import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGraphEventBus, type GraphEvent } from './graph-events.js';
import {
  ExternalEventProjectionLedger,
  projectExternalEventToRunAction,
} from './external-events.js';
import {
  checkpointOnExternalEvent,
  GraphCheckpointStore,
  verifyCheckpointIntegrity,
} from './checkpoint.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempStore(): GraphCheckpointStore {
  const dir = mkdtempSync(join(tmpdir(), 'graph-ckpt-test-'));
  tempDirs.push(dir);
  return new GraphCheckpointStore(dir);
}

describe('graph external events projection', () => {
  test('projects overload, disk-pressure, drain, and eviction to deterministic dispositions', async () => {
    const bus = createGraphEventBus();
    const seen: GraphEvent[] = [];
    bus.subscribe((ev) => { seen.push(ev); });

    const ledger = new ExternalEventProjectionLedger({ bus });

    const warnOverload = await ledger.ingest({
      eventId: 'ev-1',
      runId: 'run-alpha',
      graphId: 'graph-build',
      kind: 'overload',
      severity: 'warn',
      source: 'worker-node-a',
      reason: 'cpu load elevated',
    });
    expect(warnOverload.disposition).toBe('throttle');
    expect(warnOverload.requiresCheckpoint).toBe(false);
    expect(ledger.effectiveDisposition('run-alpha')).toBe('throttle');

    // Idempotent duplicate eventId returns exact existing projection without re-emitting
    const dup = await ledger.ingest({
      eventId: 'ev-1',
      runId: 'run-alpha',
      graphId: 'graph-build',
      kind: 'overload',
      severity: 'warn',
      source: 'worker-node-a',
      reason: 'cpu load elevated',
    });
    expect(dup.event.sequence).toBe(warnOverload.event.sequence);
    expect(ledger.listForRun('run-alpha')).toHaveLength(1);

    const diskCrit = await ledger.ingest({
      eventId: 'ev-2',
      runId: 'run-alpha',
      graphId: 'graph-build',
      kind: 'disk-pressure',
      severity: 'critical',
      source: 'worker-node-a',
      reason: 'free space below threshold',
    });
    expect(diskCrit.disposition).toBe('checkpoint-and-pause');
    expect(diskCrit.requiresCheckpoint).toBe(true);
    expect(ledger.effectiveDisposition('run-alpha')).toBe('checkpoint-and-pause');

    const evicted = await ledger.ingest({
      eventId: 'ev-3',
      runId: 'run-alpha',
      graphId: 'graph-build',
      kind: 'eviction',
      source: 'pod-scheduler',
      reason: 'preempted by host maintenance',
    });
    expect(evicted.disposition).toBe('checkpoint-and-abort');
    expect(evicted.requiresCheckpoint).toBe(true);
    expect(evicted.resumable).toBe(true);
    expect(ledger.effectiveDisposition('run-alpha')).toBe('checkpoint-and-abort');

    await bus.flush();
    expect(seen.map((e) => e.type)).toEqual([
      'external.overload',
      'external.disk-pressure',
      'external.eviction',
    ]);
  });

  test('drain defaults to critical checkpoint-and-pause', () => {
    const projected = projectExternalEventToRunAction({
      eventId: 'ev-drain',
      sequence: 1,
      runId: 'run-beta',
      graphId: 'graph-release',
      kind: 'drain',
      severity: 'critical',
      source: 'orchestrator',
      reason: 'graceful host drain',
      observedAt: new Date(1_760_000_000_000).toISOString(),
      metadata: {},
    });
    expect(projected.disposition).toBe('checkpoint-and-pause');
    expect(projected.requiresCheckpoint).toBe(true);
  });
});

describe('graph durable checkpoint store (zero-loss recovery)', () => {
  test('saves durable checksummed checkpoints and recovers prior valid checkpoint if latest is corrupted', () => {
    const store = makeTempStore();

    const first = store.save({
      runId: 'run-zero-loss',
      graphId: 'graph-deploy',
      currentNodeId: 'plan',
      runStatus: 'running',
      completedNodes: ['intake'],
      stateVars: { step: 1, target: 'web' },
      triggerReason: 'node-boundary',
    });
    const second = store.save({
      runId: 'run-zero-loss',
      graphId: 'graph-deploy',
      currentNodeId: 'build',
      runStatus: 'running',
      completedNodes: ['intake', 'plan'],
      stateVars: { step: 2, target: 'web' },
      triggerReason: 'node-boundary',
    });

    expect(verifyCheckpointIntegrity(first)).toBe(true);
    expect(verifyCheckpointIntegrity(second)).toBe(true);
    expect(second.sequence).toBe(2);

    // Simulate torn/corrupted write on latest.json AND on the 2nd checkpoint file
    const runDir = store.runDirectory('run-zero-loss');
    const secondFile = readdirSync(runDir).find((f) => f.startsWith('000002-'))!;
    writeFileSync(join(runDir, 'latest.json'), '{"truncated": true', 'utf8');
    writeFileSync(
      join(runDir, secondFile),
      JSON.stringify({ ...second, stateVars: { step: 999, tampered: true } }),
      'utf8',
    );

    const recovered = store.recoverLatestValid('run-zero-loss');
    expect(recovered.checkpoint?.checkpointId).toBe(first.checkpointId);
    expect(recovered.checkpoint?.sequence).toBe(1);
    expect(recovered.checkpoint?.completedNodes).toEqual(['intake']);
    expect(recovered.skippedCorruptFiles).toEqual(['latest.json', secondFile]);
  });

  test('checkpointOnExternalEvent persists paused/aborted state with event linkage and skips throttle warnings', async () => {
    const store = makeTempStore();
    const ledger = new ExternalEventProjectionLedger();

    const warn = await ledger.ingest({
      eventId: 'ev-warn',
      runId: 'run-ext',
      graphId: 'graph-app',
      kind: 'overload',
      severity: 'warn',
      source: 'worker-b',
      reason: 'temporary spike',
    });
    const skipped = checkpointOnExternalEvent(store, warn, {
      currentNodeId: 'verify',
      completedNodes: ['plan', 'code'],
      stateVars: { attempt: 1 },
    });
    expect(skipped).toBeNull();

    const drain = await ledger.ingest({
      eventId: 'ev-drain-1',
      runId: 'run-ext',
      graphId: 'graph-app',
      kind: 'drain',
      source: 'worker-b',
      reason: 'rolling restart',
    });
    const saved = checkpointOnExternalEvent(store, drain, {
      currentNodeId: 'verify',
      completedNodes: ['plan', 'code'],
      stateVars: { attempt: 1 },
    });
    expect(saved).not.toBeNull();
    expect(saved?.runStatus).toBe('paused');
    expect(saved?.externalEventId).toBe('ev-drain-1');
    expect(saved?.externalDisposition).toBe('checkpoint-and-pause');

    const recovered = store.recoverLatestValid('run-ext');
    expect(recovered.checkpoint?.checkpointId).toBe(saved?.checkpointId);
    expect(recovered.skippedCorruptFiles).toEqual([]);
  });
});
