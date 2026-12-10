// RES-BURST-LEASE-BROKEN-SUPERVISOR-1 — Broken diagnosis is attributable and an isolated restart restores the supervisor tick.
import { join } from 'node:path';
import { gp } from '../../../guardian-agent/def.js';
import {
  projectResourceGuardianStatus,
  restartBrokenSupervisorRecovery,
} from '../../../nexus/api/resource-guardian-diagnosis.js';
import type { ResourceReconcileSnapshot } from '../../../resource-ledger/guardian-reconcile.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RES-BURST-LEASE-BROKEN-SUPERVISOR-DIAGNOSIS',
    title: 'Broken diagnosis is attributable and an isolated restart restores the supervisor tick',
    async run(ctx) {
      const leaseCadenceMin = gp('lease_every_min');
      const nowMs = Date.UTC(2026, 11, 9, 4, ctx.seed, 0);
      const now = new Date(nowMs);
      const isolatedRoot = join(ctx.universeRoot, `guardian-recovery-s${ctx.seed}`);

      const readySnapshot = {
        ledgerPath: '/tmp/isolated/events.jsonl',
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

      const brokenSup = {
        id: 'res-burst-lease',
        status: 'broken' as const,
        via: 'trigger' as const,
        owner: 'GUARDIAN',
        lastAt: new Date(nowMs - (leaseCadenceMin * 2) * 60_000).toISOString(),
        lastStatus: 'exception',
        reason: 'trigger /tmp/state/stop failed exit 3',
      };

      const apiRes = projectResourceGuardianStatus({
        getSnapshot: () => readySnapshot,
        getFailure: () => null,
        now: () => now,
        supervisors: [brokenSup],
      });
      const apiBody = (await apiRes.json()) as {
        state: string;
        stale: boolean;
        broken: boolean;
        staleReason: string;
        recoveryPath: { isolated: boolean; mode: string; allowsCleanupSideEffects: boolean };
      };

      const recovery = await restartBrokenSupervisorRecovery({
        stateDir: isolatedRoot,
        now: () => now,
        supervisor: brokenSup,
        async restartTick(root) {
          return {
            ok: root === isolatedRoot,
            tickAt: new Date(nowMs - 60_000).toISOString(),
          };
        },
      });

      const nonTargetRes = projectResourceGuardianStatus({
        getSnapshot: () => null,
        getFailure: () => null,
      });
      const nonTargetBody = (await nonTargetRes.json()) as {
        state: string;
        stale: boolean;
        staleReason: string;
      };

      const obs = {
        apiState: apiBody.state,
        apiStale: apiBody.stale,
        apiBroken: apiBody.broken,
        apiReason: apiBody.staleReason,
        recoveryIsolated: apiBody.recoveryPath.isolated,
        recoveryNoCleanup: apiBody.recoveryPath.allowsCleanupSideEffects === false,
        recovered: recovery.recovered,
        recoveredWithinCadence: recovery.after.tickWithinCadence,
        recoveryCleanupSideEffects: recovery.cleanupSideEffects,
        nonTargetState: nonTargetBody.state,
        nonTargetReason: nonTargetBody.staleReason,
      };
      ctx.recorder.event('res-burst-lease.broken-diagnosis', obs);

      const want = {
        apiState: 'broken',
        apiStale: true,
        apiBroken: true,
        apiReason: 'res-burst-lease: trigger [path] failed exit 3',
        recoveryIsolated: true,
        recoveryNoCleanup: true,
        recovered: true,
        recoveredWithinCadence: true,
        recoveryCleanupSideEffects: 0,
        nonTargetState: 'pending',
        nonTargetReason: 'guardian-has-not-reconciled',
      };
      if (JSON.stringify(obs) !== JSON.stringify(want)) {
        return fail('res-burst-lease-diagnosis-mismatch', JSON.stringify({ obs, want }));
      }
      return { ok: true };
    },
  },
];
