import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gp } from '../../guardian-agent/def.js';
import { setLatestResourceSnapshotForTest, type ResourceReconcileSnapshot } from '../../resource-ledger/guardian-reconcile.js';
import { handleResourceGuardianApi } from './resource-guardian.js';
import {
  diagnoseResourceSupervisor,
  projectResourceGuardianStatus,
  restartBrokenSupervisorRecovery,
} from './resource-guardian-diagnosis.js';

const tempDirs: string[] = [];

function makeIsolatedRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'res-guardian-isolated-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  setLatestResourceSnapshotForTest(null);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('RES-BURST-LEASE-BROKEN-SUPERVISOR-1: attributable broken diagnosis & isolated restart tick recovery', () => {
  const leaseCadenceMin = gp('lease_every_min');

  test('regression: broken res-burst-lease cannot hide behind ready snapshot; diagnoses broken reason with isolated recovery path', async () => {
    const now = new Date('2026-12-09T03:00:00.000Z');
    const readySnapshot = {
      ledgerPath: '/Users/secret-owner/.elanous/resource-ledger/events.jsonl',
      readStatus: 'ok' as const,
      matrix: [],
      leases: [],
      recentReclaims: [],
      measurements: [],
      utilization: { observedAt: now.toISOString(), readStatus: 'ok' as const, hosts: [], lanes: [], idleHosts: [] },
      findings: [],
      cleanup: { mode: 'dry-run' as const, candidates: [], reaped: [], skipped: [], errors: [], mutations: [] },
      releaseReservation: { status: 'free' as const },
      hostReadiness: {} as never,
      observedAt: now.toISOString(),
      stale: false,
    } satisfies ResourceReconcileSnapshot;

    // origin/main would have returned state:'ready', stale:false here even while res-burst-lease was broken.
    const res = projectResourceGuardianStatus({
      getSnapshot: () => readySnapshot,
      getFailure: () => null,
      now: () => now,
      supervisors: [
        {
          id: 'res-burst-lease',
          status: 'broken',
          via: 'trigger',
          owner: 'GUARDIAN',
          lastAt: '2026-12-09T02:20:00.000Z',
          lastStatus: 'exception',
          reason: 'exception in /private/var/run/res-burst-lease: failed start',
        },
      ],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      state: string;
      stale: boolean;
      staleReason: string;
      broken: boolean;
      supervisor: ReturnType<typeof diagnoseResourceSupervisor>;
      recoveryPath: { isolated: boolean; allowsCleanupSideEffects: boolean; mode: string; action: string };
    };

    expect(body.state).toBe('broken');
    expect(body.stale).toBe(true);
    expect(body.broken).toBe(true);
    expect(body.staleReason).toContain('res-burst-lease');
    expect(body.staleReason).toContain('[path]');
    expect(body.supervisor.id).toBe('res-burst-lease');
    expect(body.supervisor.cadenceMin).toBe(leaseCadenceMin);
    expect(body.recoveryPath).toEqual({
      isolated: true,
      mode: 'supervisor-restart',
      action: 'restart res-burst-lease in isolated supervisor lane',
      allowsCleanupSideEffects: false,
    });
  });

  test('isolated restart restores res-burst-lease tick within policy cadence (15 min) with 0 cleanup side effects', async () => {
    const isolatedRoot = makeIsolatedRoot();
    const t0 = Date.parse('2026-12-09T03:00:00.000Z');
    const restartedRoots: string[] = [];

    const recovered = await restartBrokenSupervisorRecovery({
      stateDir: isolatedRoot,
      now: () => new Date(t0),
      supervisor: {
        id: 'res-burst-lease',
        status: 'broken',
        via: 'trigger',
        owner: 'GUARDIAN',
        lastAt: new Date(t0 - (leaseCadenceMin * 2) * 60_000).toISOString(),
        lastStatus: 'exception',
        reason: 'trigger exit 3 on stop step',
      },
      async restartTick(root) {
        restartedRoots.push(root);
        return {
          ok: true,
          tickAt: new Date(t0 - 2 * 60_000).toISOString(),
        };
      },
    });

    expect(restartedRoots).toEqual([isolatedRoot]);
    expect(recovered.cleanupSideEffects).toBe(0);
    expect(recovered.before.broken).toBe(true);
    expect(recovered.before.tickWithinCadence).toBe(false);
    expect(recovered.recovered).toBe(true);
    expect(recovered.recoveredFrom).toBe('res-burst-lease: trigger exit 3 on stop step');
    expect(recovered.after.broken).toBe(false);
    expect(recovered.after.tickWithinCadence).toBe(true);
    expect(recovered.after.tickAgeMin).toBeLessThanOrEqual(leaseCadenceMin);
    expect(recovered.after.recoveryPath.mode).toBe('none');
  });

  test('non-target inputs (zero-arg default calls without supervisor input) match origin/main byte-for-byte', async () => {
    // 1) Pending when neither snapshot nor failure exists
    const pendingRes = handleResourceGuardianApi();
    expect(pendingRes.status).toBe(200);
    expect(await pendingRes.json()).toEqual({
      state: 'pending',
      stale: true,
      observedAt: null,
      staleReason: 'guardian-has-not-reconciled',
      findings: [],
      cleanup: { reaped: 0, skipped: 0, errors: 0 },
    });

    // 2) Ready snapshot without supervisor input returns exact main shape
    const snapshot = {
      ledgerPath: '/tmp/events.jsonl',
      readStatus: 'ok' as const,
      matrix: [],
      leases: [],
      recentReclaims: [],
      measurements: [],
      utilization: { observedAt: '2026-12-09T03:00:00.000Z', readStatus: 'ok' as const, hosts: [], lanes: [], idleHosts: [] },
      findings: [],
      cleanup: { mode: 'dry-run' as const, candidates: [], reaped: [], skipped: [], errors: [], mutations: [] },
      releaseReservation: { status: 'free' as const },
      hostReadiness: {} as never,
      observedAt: '2026-12-09T03:00:00.000Z',
      stale: false,
    } satisfies ResourceReconcileSnapshot;
    setLatestResourceSnapshotForTest(snapshot);
    const readyRes = handleResourceGuardianApi();
    expect(readyRes.status).toBe(200);
    expect(await readyRes.json()).toEqual({
      state: 'ready',
      stale: false,
      observedAt: '2026-12-09T03:00:00.000Z',
      findings: [],
      cleanup: { reaped: 0, skipped: 0, errors: 0 },
      releaseReservation: { status: 'free', reason: 'free' },
    });
  });
});
