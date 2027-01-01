import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppLifecycleStore } from './app-db.js';
import { backfillAppLifecycleCreated, createAppLifecycleMutationWriters } from './app-lifecycle-ledger.js';
import { promoteAppToLive } from './app-promote.js';
import { createAppSimulationStore } from './app-simulation-db.js';
import { createAppSimulationRoute } from './app-simulation-route.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('APP-LIFECYCLE-MUTATION-WRITERS', () => {
  test('writers record create, simulation receipt, promote, rollback, trash, restore, and purge transitions durably', () => {
    const dir = mkdtempSync(join(tmpdir(), 'app-lifecycle-writers-'));
    tempDirs.push(dir);
    const lifecycle = createAppLifecycleStore(join(dir, 'app-lifecycle.sqlite'));
    const fingerprint = 'b'.repeat(64);
    let seq = 0;
    const writers = createAppLifecycleMutationWriters(lifecycle, {
      id: () => `evt-${++seq}`,
      now: () => new Date(`2026-12-02T01:00:${String(seq).padStart(2, '0')}.000Z`),
    });

    try {
      const created = writers.recordCreated({ appId: 'coffee-orders', appVersion: 'v1', appFingerprint: fingerprint });
      expect(created?.status).toBe('draft');
      expect(created?.currentVersion).toBe('v1');

      // Failed simulation writes only 'simulated' (failed) and never advances latestReceiptId.
      const failedSim = writers.recordSimulationReceipt({
        appId: 'coffee-orders',
        runId: 'sim-fail-1',
        outcome: 'failed',
        receiptId: 'rcpt-failed-1',
        appFingerprint: fingerprint,
      });
      expect(failedSim?.latestReceiptId).toBeNull();
      expect(failedSim?.latestEvent.action).toBe('simulated');
      expect(failedSim?.latestEvent.outcome).toBe('failed');
      expect(failedSim?.latestEvent.reasonCode).toBe('simulation-failed');

      // Passed simulation writes 'simulated' (succeeded) + 'receipt-issued'.
      const passedSim = writers.recordSimulationReceipt({
        appId: 'coffee-orders',
        runId: 'sim-pass-1',
        outcome: 'succeeded',
        receiptId: 'rcpt-pass-1',
        appFingerprint: fingerprint,
      });
      expect(passedSim?.latestReceiptId).toBe('rcpt-pass-1');
      expect(passedSim?.latestEvent.action).toBe('receipt-issued');

      // Promote v1 -> v2 -> rollback -> trash -> restore -> purge.
      const promotedV1 = writers.recordPromoted({
        appId: 'coffee-orders',
        appVersion: 'v1',
        appFingerprint: fingerprint,
        runId: 'sim-pass-1',
        receiptId: 'rcpt-pass-1',
      });
      expect(promotedV1?.status).toBe('live');

      const promotedV2 = writers.recordPromoted({ appId: 'coffee-orders', appVersion: 'v2' });
      expect(promotedV2?.currentVersion).toBe('v2');
      expect(promotedV2?.previousVersion).toBe('v1');

      const rolledBack = writers.recordRolledBack({ appId: 'coffee-orders' });
      expect(rolledBack?.status).toBe('live');
      expect(rolledBack?.currentVersion).toBe('v1');

      const trashed = writers.recordDeleted({ appId: 'coffee-orders', mode: 'trash' });
      expect(trashed?.status).toBe('trashed');

      const restored = writers.recordRestored({ appId: 'coffee-orders' });
      expect(restored?.status).toBe('live');

      const purged = writers.recordDeleted({ appId: 'coffee-orders', mode: 'purge' });
      expect(purged?.status).toBe('purged');
    } finally {
      lifecycle.close();
    }
  });

  test('app simulation route records committed simulation lifecycle events and suppresses uncommitted failures', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'app-sim-lifecycle-route-'));
    tempDirs.push(dir);
    const simStore = createAppSimulationStore(join(dir, 'app-simulation.sqlite'));
    const lifecycle = createAppLifecycleStore(join(dir, 'app-lifecycle.sqlite'));
    const fingerprint = 'c'.repeat(64);
    const writers = createAppLifecycleMutationWriters(lifecycle);
    writers.recordCreated({ appId: 'voice-notes', appVersion: 'v1', appFingerprint: fingerprint });

    let mode: 'pass' | 'fail' | 'drift' = 'pass';
    let fpCalls = 0;
    const route = createAppSimulationRoute({
      store: simStore,
      lifecycle,
      authorize: (request) => request.headers.get('authorization') === 'Bearer owner',
      hasApp: (slug) => slug === 'voice-notes',
      fingerprintApp: () => {
        fpCalls += 1;
        return mode === 'drift' && fpCalls % 2 === 0 ? 'd'.repeat(64) : fingerprint;
      },
      publish: () => undefined,
      runSimulation: () => {
        const runId = mode === 'fail' ? 'run-fail-1' : mode === 'drift' ? 'run-drift-1' : 'run-pass-1';
        const receiptId = mode === 'fail' ? 'rcpt-fail-1' : mode === 'drift' ? 'rcpt-drift-1' : 'rcpt-pass-1';
        return {
          runId,
          events: [{
            kind: 'app.sim.step' as const,
            appId: 'voice-notes',
            runId,
            ts: 100,
            data: { step: 'check', message: 'checked', receiptId },
          }],
          receipts: [{
            id: receiptId,
            appId: 'voice-notes',
            runId,
            outcome: mode === 'fail' ? 'failed' as const : 'passed' as const,
            summary: mode === 'fail' ? 'check failed' : 'check passed',
          }],
        };
      },
    });

    try {
      const url = 'http://nexus.invalid/v1/apps/voice-notes/simulations/run';

      // Unauthorized call writes zero lifecycle events.
      const denied = await route(new Request(url, { method: 'POST' }));
      expect(denied?.status).toBe(401);
      expect(lifecycle.events('voice-notes').map(e => e.action)).toEqual(['created']);

      // Source drift aborts before commit and writes zero lifecycle events.
      mode = 'drift';
      const drifted = await route(new Request(url, { method: 'POST', headers: { authorization: 'Bearer owner' } }));
      expect(drifted?.status).toBe(502);
      expect(lifecycle.events('voice-notes').map(e => e.action)).toEqual(['created']);

      // Committed failed simulation writes 'simulated' (failed) without 'receipt-issued'.
      mode = 'fail';
      const failed = await route(new Request(url, { method: 'POST', headers: { authorization: 'Bearer owner' } }));
      expect(failed?.status).toBe(200);
      expect(lifecycle.events('voice-notes').map(e => `${e.action}:${e.outcome}`)).toEqual([
        'created:succeeded',
        'simulated:failed',
      ]);
      expect(lifecycle.snapshot('voice-notes')?.latestReceiptId).toBeNull();

      // Committed passed simulation writes 'simulated' (succeeded) + 'receipt-issued'.
      mode = 'pass';
      const passed = await route(new Request(url, { method: 'POST', headers: { authorization: 'Bearer owner' } }));
      expect(passed?.status).toBe(200);
      expect(lifecycle.events('voice-notes').map(e => `${e.action}:${e.outcome}`)).toEqual([
        'created:succeeded',
        'simulated:failed',
        'simulated:succeeded',
        'receipt-issued:succeeded',
      ]);
      expect(lifecycle.snapshot('voice-notes')?.latestReceiptId).toBe('rcpt-pass-1');
    } finally {
      simStore.close();
      lifecycle.close();
    }
  });

  test('a later simulation does not promote or change the live version', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'app-live-simulation-'));
    tempDirs.push(dir);
    const lifecycle = createAppLifecycleStore(join(dir, 'lifecycle.sqlite'));
    const simulations = createAppSimulationStore(join(dir, 'simulations.sqlite'));
    const writers = createAppLifecycleMutationWriters(lifecycle);
    writers.recordCreated({ appId: 'notes', appVersion: 'live-v1' });
    writers.recordPromoted({ appId: 'notes', appVersion: 'live-v1' });
    const route = createAppSimulationRoute({
      store: simulations, lifecycle, authorize: () => true, hasApp: () => true,
      fingerprintApp: () => 'b'.repeat(64), publish: () => undefined,
      runSimulation: () => ({ runId: 'preview-run',
        events: [{ kind: 'app.sim.step', appId: 'notes', runId: 'preview-run', ts: 1,
          data: { step: 'check', message: 'checked', receiptId: 'preview-receipt' } }],
        receipts: [{ id: 'preview-receipt', appId: 'notes', runId: 'preview-run', outcome: 'passed', summary: 'checked' }] }),
    });
    try {
      const response = await route(new Request('http://nexus.invalid/v1/apps/notes/simulations/run', { method: 'POST' }));
      expect(response?.status).toBe(200);
      expect(simulations.snapshot('notes').runId).toBe('preview-run');
      expect(lifecycle.snapshot('notes')?.currentVersion).toBe('live-v1');
      expect(lifecycle.snapshot('notes')?.status).toBe('live');
      expect(lifecycle.events('notes').map(event => event.action)).toEqual([
        'created', 'promoted', 'simulated', 'receipt-issued',
      ]);
    } finally { simulations.close(); lifecycle.close(); }
  });

  test('promote entrypoint records created then promoted through the shared writers even when the ledger has no row yet', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'app-promote-writers-'));
    tempDirs.push(dir);
    const lifecycle = createAppLifecycleStore(join(dir, 'app-lifecycle.sqlite'));
    const fingerprint = 'e'.repeat(64);
    const now = new Date('2026-12-02T02:00:00.000Z');
    const receipt = { id: 'rcpt-1', appId: 'late-app', runId: 'run-1', createdAt: now.toISOString(), outcome: 'passed' as const, summary: 'ok', appFingerprint: fingerprint };
    const deps = {
      simulations: { snapshot: () => ({ status: 'passed' as const, runId: 'run-1', receipts: [receipt],
        events: [{ id: 'e1', kind: 'app.sim.step' as const, appId: 'late-app', runId: 'run-1', ts: now.getTime(), data: { step: 'check', message: 'ok', receiptId: 'rcpt-1' } }] }) },
      lifecycle,
      currentFingerprint: () => fingerprint,
      withSourceLock: async <T>(_appId: string, run: (assertHeld: () => void) => T | Promise<T>): Promise<T> => await run(() => undefined),
      config: { appPromoteReceiptTtlMs: 60_000 },
      now: () => now,
    };
    try {
      // E1 (pinned): a rejected promotion writes nothing, exactly like main.
      expect(await promoteAppToLive({ appId: 'late-app', fingerprint, receiptId: 'missing' }, deps)).toEqual({ outcome: 'rejected', reason: 'receipt-missing' });
      expect(lifecycle.events('late-app')).toEqual([]);

      const result = await promoteAppToLive({ appId: 'late-app', fingerprint, receiptId: 'rcpt-1' }, deps);
      expect(result.outcome).toBe('promoted');
      expect(lifecycle.events('late-app').map(e => `${e.action}:${e.environment}:${e.outcome}`)).toEqual([
        'created:simulation:succeeded',
        'promoted:live:succeeded',
      ]);
      expect(lifecycle.snapshot('late-app')?.status).toBe('live');
      expect(lifecycle.snapshot('late-app')?.currentVersion).toBe('eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee');
      expect(lifecycle.snapshot('late-app')?.eventCount).toBe(2);
    } finally {
      lifecycle.close();
    }
  });

  test('boot backfill creates exactly one created event per app slug and is idempotent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'app-backfill-writers-'));
    tempDirs.push(dir);
    const lifecycle = createAppLifecycleStore(join(dir, 'app-lifecycle.sqlite'));
    try {
      backfillAppLifecycleCreated(lifecycle, ['alpha-app', 'beta-app']);
      backfillAppLifecycleCreated(lifecycle, ['alpha-app', 'beta-app', 'gamma-app']);
      expect(lifecycle.events('alpha-app').map(e => e.action)).toEqual(['created']);
      expect(lifecycle.events('beta-app').map(e => e.action)).toEqual(['created']);
      expect(lifecycle.snapshot('gamma-app')?.status).toBe('draft');
      expect(lifecycle.events('alpha-app')[0]).toMatchObject({ environment: 'simulation', actor: 'system', outcome: 'succeeded' });
    } finally {
      lifecycle.close();
    }
  });
});
