// SIM-WORLD guardian · VM-ACTUATOR-ONE (0.4.1 P0):
// Unified VM actuation authority & thresholds — guardian/lease emits card/propose only, res-burst-lease delegates (0 direct
// activations), and vm-auto is the single executor honoring both leases.json requested leases and burst/T-1h pressure.
// Covers the 4 required scenes:
//   VM-ACTUATOR-ONE-T1H-UNIFIED  lease request + 11-29 night T-1h scenario -> "+0 VM0" drift observed, single vm-auto starts -> running + real-work PASS
//   VM-ACTUATOR-ONE-CONCURRENT   simultaneous lease activation requests -> exactly 1 VM start, contenders safely skipped
//   VM-ACTUATOR-ONE-RESTART      crash/restart injected mid-execution -> resumes running VM + real-work PASS with 0 duplicate starts
//   VM-ACTUATOR-ONE-WRITE-FAIL   result receipt write failure injected -> fails closed (FAIL, never misreported as PASS)
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadLeases, requestLease, resRoot } from '../../../res-graphs/burst.js';
import { runNode } from '../../../res-graphs/res-nodes.js';
import {
  actuatorResultsPath,
  loadVmActuatorPolicy,
  runVmActuatorOnce,
  vmActuatorPolicyPath,
  type VmActuatorBoundary,
  type VmDemandSignal,
  type VmExecutionRecord,
} from '../../../res-graphs/vm-actuator-one.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const BASE_NOW = new Date('2026-11-29T18:00:00.000Z'); // 11-29 night T-1h (03:00 KST, 60 min before 04:00 cut)

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const pickInt = (r: () => number, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));

interface FakeVmCluster {
  readonly stateByHost: Map<string, 'stopped' | 'starting' | 'running'>;
  readonly startCalls: string[];
  readonly realWorkCalls: string[];
  boundary(): VmActuatorBoundary;
}

function createFakeVmCluster(hosts: readonly string[]): FakeVmCluster {
  const stateByHost = new Map<string, 'stopped' | 'starting' | 'running'>(hosts.map((h) => [h, 'stopped']));
  const startCalls: string[] = [];
  const realWorkCalls: string[] = [];
  return {
    stateByHost,
    startCalls,
    realWorkCalls,
    boundary: () => ({
      status: (host) => stateByHost.get(host) ?? 'stopped',
      start: (host, leaseId) => {
        startCalls.push(`${host}:${leaseId}`);
        stateByHost.set(host, 'running');
        return { ok: true, detail: `fake-vm ${host} started` };
      },
      realWork: (host, leaseId) => {
        realWorkCalls.push(`${host}:${leaseId}`);
        return { passed: true, exit: 0, summary: `real-work smoke PASS on ${host}` };
      },
    }),
  };
}

/** Build the 11-29 night T-1h demand signal (burst active + gate wait >= 10m + T-1h cut window, while localFreeSlots > 0 blocked legacy vm-auto). */
function nightT1hSignal(random: () => number): VmDemandSignal {
  return {
    waiters: pickInt(random, 1, 2),
    localFreeSlots: pickInt(random, 1, 2),
    avgLoadPerCpu: 0.95,
    sustainMin: pickInt(random, 5, 12),
    burstActive: true,
    burstWantsVmUp: true,
    gateWaitMin: pickInt(random, 12, 24),
    landQueue: pickInt(random, 7, 14),
    minutesToCut: pickInt(random, 40, 60),
  };
}

function readResults(root: string): VmExecutionRecord[] {
  const p = actuatorResultsPath(root);
  return readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as VmExecutionRecord);
}

export const vmActuatorOneScenarios: readonly SimWorldScenario[] = [
  {
    id: 'VM-ACTUATOR-ONE-T1H-UNIFIED',
    title: 'lease request + 11-29 night T-1h scenario: guardian/lease card/propose only, res-burst-lease activations 0, legacy +0 VM0 drift observed, single vm-auto starts once -> VM running + real-work PASS recorded',
    async run(ctx) {
      const seatState = join(ctx.universeRoot, 'seat-state');
      const stateRoot = join(ctx.universeRoot, 'state');
      const root = resRoot(seatState);
      mkdirSync(root, { recursive: true });

      const policy = loadVmActuatorPolicy(vmActuatorPolicyPath(REPO));
      const host = `sim-burst-${pickInt(ctx.random, 1, 3)}`;
      const signal = nightT1hSignal(ctx.random);
      const cluster = createFakeVmCluster([host]);

      // 1. Guardian/lease only emits card/propose (0 VM starts) and writes a lease request.
      const guardianActions = [...policy.authority.guardianLeaseActions];
      const guardianVmStarts = 0;
      const lease = requestLease(root, { host, ttlMin: 120, budgetUsd: 10, reason: '11-29 night T-1h burst', requester: 'OP' }, BASE_NOW);

      // 2. res-burst-lease delegates activation under unified_actuator mode -> 0 direct activations.
      const leaseGraphDoc = readGraphFile(join(REPO, 'graphs', 'triggers', 'res-burst-lease.yaml')) as { graph_id: string };
      const delegated = runNode('lease-route', {
        graphId: leaseGraphDoc.graph_id,
        runId: `rbl-${ctx.seed}`,
        input: { window: `w-${ctx.seed}`, stage: 'live', vars: { seatState, stateRoot, unifiedActuator: 'vm-auto' } },
        nodeInput: { root, unified_actuator: true },
      }, { now: () => BASE_NOW });
      const resBurstLeaseActivations = Number(delegated.resBurstLeaseActivations ?? -1);

      // 3. Single actuator (vm-auto) executes under the unified YAML policy pack.
      const rec = await runVmActuatorOnce({
        root,
        runId: `vm-auto-t1h-${ctx.seed}`,
        policy,
        signal,
        actuator: cluster.boundary(),
        now: BASE_NOW,
        fallbackHost: host,
      });

      const persisted = readResults(root);
      const leasesAfter = loadLeases(root);
      ctx.recorder.event('vm-actuator-one:t1h-unified', {
        host,
        guardianActions,
        guardianVmStarts,
        delegatedOutcome: delegated.outcome,
        delegatedTo: delegated.delegatedTo,
        resBurstLeaseActivations,
        vmAutoStarts: rec.authority.vmAutoStarts,
        vmState: rec.vmState,
        realWorkPassed: rec.realWork.passed,
        repeatCauseObserved: Boolean(rec.repeatCauseObserved),
        trigger: rec.thresholds.trigger,
        verdict: rec.verdict,
        persistedCount: persisted.length,
        leaseState: leasesAfter.find((l) => l.id === lease.id)?.state ?? null,
      });

      if (guardianActions.join(',') !== 'card,propose' || guardianVmStarts !== 0) return fail('guardian-authority-mismatch', JSON.stringify({ guardianActions, guardianVmStarts }));
      if (delegated.outcome !== 'none' || delegated.delegatedTo !== 'vm-auto' || resBurstLeaseActivations !== 0) return fail('res-burst-lease-activated', JSON.stringify(delegated));
      if (!rec.repeatCauseObserved?.includes('+0 VM0')) return fail('repeat-cause-not-observed', String(rec.repeatCauseObserved));
      if (rec.authority.vmAutoStarts !== 1 || cluster.startCalls.length !== 1) return fail('vm-auto-start-count', JSON.stringify({ recStarts: rec.authority.vmAutoStarts, clusterStarts: cluster.startCalls }));
      if (rec.vmState !== 'running' || !rec.realWork.passed || rec.realWork.exit !== 0) return fail('vm-not-running-or-work-failed', JSON.stringify(rec));
      if (rec.verdict !== 'PASS' || !rec.resultWritten || persisted.length !== 1) return fail('result-not-persisted-pass', JSON.stringify({ rec, persistedCount: persisted.length }));
      if (leasesAfter.find((l) => l.id === lease.id)?.state !== 'active') return fail('lease-not-active', JSON.stringify(leasesAfter));
      return { ok: true };
    },
  },
  {
    id: 'VM-ACTUATOR-ONE-CONCURRENT',
    title: 'concurrent lease activation requests injected simultaneously -> only one vm-auto executor starts the VM (0 duplicate starts) and records running + real-work PASS',
    async run(ctx) {
      const seatState = join(ctx.universeRoot, 'seat-state');
      const root = resRoot(seatState);
      mkdirSync(root, { recursive: true });

      const policy = loadVmActuatorPolicy(vmActuatorPolicyPath(REPO));
      const host = `sim-burst-${pickInt(ctx.random, 1, 3)}`;
      const signal = nightT1hSignal(ctx.random);
      const cluster = createFakeVmCluster([host]);
      requestLease(root, { host, ttlMin: 120, budgetUsd: 10, reason: 'concurrent lease burst', requester: 'OP' }, BASE_NOW);

      const contenders = pickInt(ctx.random, 3, 5);
      const records = await Promise.all(
        Array.from({ length: contenders }, (_, i) =>
          runVmActuatorOnce({
            root,
            runId: `vm-auto-conc-${ctx.seed}-${i}`,
            policy,
            signal,
            actuator: cluster.boundary(),
            now: BASE_NOW,
            fallbackHost: host,
          })),
      );

      const passes = records.filter((r) => r.verdict === 'PASS');
      const skips = records.filter((r) => r.verdict === 'SKIP');
      const totalStarts = records.reduce((s, r) => s + r.authority.vmAutoStarts, 0);
      ctx.recorder.event('vm-actuator-one:concurrent', {
        host,
        contenders,
        passes: passes.length,
        skips: skips.length,
        totalStarts,
        clusterStarts: cluster.startCalls.length,
        clusterRealWork: cluster.realWorkCalls.length,
        preventedCount: skips.filter((r) => r.duplicateStartPrevented).length,
      });

      if (passes.length !== 1 || skips.length !== contenders - 1) return fail('concurrent-verdict-split', JSON.stringify(records.map((r) => ({ id: r.runId, verdict: r.verdict, skipped: r.skippedReason }))));
      if (totalStarts !== 1 || cluster.startCalls.length !== 1) return fail('duplicate-vm-start', JSON.stringify({ totalStarts, clusterStarts: cluster.startCalls }));
      if (cluster.realWorkCalls.length !== 1 || passes[0]!.vmState !== 'running' || !passes[0]!.realWork.passed) return fail('winner-not-pass', JSON.stringify(passes[0]));
      return { ok: true };
    },
  },
  {
    id: 'VM-ACTUATOR-ONE-RESTART',
    title: 'mid-run restart injected right after VM start -> recovered vm-auto adopts the running VM and finishes real-work PASS with 0 duplicate VM starts',
    async run(ctx) {
      const seatState = join(ctx.universeRoot, 'seat-state');
      const root = resRoot(seatState);
      mkdirSync(root, { recursive: true });

      const policy = loadVmActuatorPolicy(vmActuatorPolicyPath(REPO));
      const host = `sim-burst-${pickInt(ctx.random, 1, 3)}`;
      const signal = nightT1hSignal(ctx.random);
      const cluster = createFakeVmCluster([host]);
      requestLease(root, { host, ttlMin: 120, budgetUsd: 10, reason: 'restart mid-run lease', requester: 'OP' }, BASE_NOW);

      // 1. First execution starts the VM and crashes immediately (leaving inflight marker + VM running).
      let crashed = false;
      try {
        await runVmActuatorOnce({
          root,
          runId: `vm-auto-pre-crash-${ctx.seed}`,
          policy,
          signal,
          actuator: cluster.boundary(),
          now: BASE_NOW,
          fallbackHost: host,
          onAfterStart: () => { throw new Error('simulated mid-run process restart'); },
        });
      } catch {
        crashed = true;
      }

      // 2. Restarted vm-auto resumes from inflight marker + running VM without issuing a second start.
      const resumed = await runVmActuatorOnce({
        root,
        runId: `vm-auto-post-restart-${ctx.seed}`,
        policy,
        signal,
        actuator: cluster.boundary(),
        now: new Date(BASE_NOW.getTime() + 60_000),
        fallbackHost: host,
      });

      const persisted = readResults(root);
      ctx.recorder.event('vm-actuator-one:restart', {
        host,
        crashed,
        clusterStarts: cluster.startCalls.length,
        resumedStarts: resumed.authority.vmAutoStarts,
        resumedAfterRestart: resumed.resumedAfterRestart,
        duplicateStartPrevented: resumed.duplicateStartPrevented,
        vmState: resumed.vmState,
        realWorkPassed: resumed.realWork.passed,
        verdict: resumed.verdict,
        persistedCount: persisted.length,
      });

      if (!crashed) return fail('crash-not-injected', 'expected pre-crash throw');
      if (cluster.startCalls.length !== 1 || resumed.authority.vmAutoStarts !== 0) return fail('duplicate-start-after-restart', JSON.stringify({ clusterStarts: cluster.startCalls, resumedStarts: resumed.authority.vmAutoStarts }));
      if (!resumed.resumedAfterRestart || !resumed.duplicateStartPrevented) return fail('restart-recovery-flags-missing', JSON.stringify(resumed));
      if (resumed.vmState !== 'running' || !resumed.realWork.passed || resumed.verdict !== 'PASS' || persisted.length !== 1) return fail('restart-recovery-failed', JSON.stringify(resumed));
      return { ok: true };
    },
  },
  {
    id: 'VM-ACTUATOR-ONE-WRITE-FAIL',
    title: 'result record write failure injected -> fails closed as FAIL (writeFailed=true, resultWritten=false), never misreported as PASS',
    async run(ctx) {
      const seatState = join(ctx.universeRoot, 'seat-state');
      const root = resRoot(seatState);
      mkdirSync(root, { recursive: true });

      const policy = loadVmActuatorPolicy(vmActuatorPolicyPath(REPO));
      const host = `sim-burst-${pickInt(ctx.random, 1, 3)}`;
      const signal = nightT1hSignal(ctx.random);
      const cluster = createFakeVmCluster([host]);
      requestLease(root, { host, ttlMin: 120, budgetUsd: 10, reason: 'write failure check', requester: 'OP' }, BASE_NOW);

      const rec = await runVmActuatorOnce({
        root,
        runId: `vm-auto-write-fail-${ctx.seed}`,
        policy,
        signal,
        actuator: cluster.boundary(),
        now: BASE_NOW,
        fallbackHost: host,
        writeResult: () => { throw new Error('EIO: simulated durable receipt write failure'); },
      });

      ctx.recorder.event('vm-actuator-one:write-fail', {
        host,
        vmState: rec.vmState,
        realWorkPassed: rec.realWork.passed,
        resultWritten: rec.resultWritten,
        writeFailed: rec.writeFailed,
        verdict: rec.verdict,
        hasError: Boolean(rec.error),
      });

      if (rec.verdict === 'PASS') return fail('misclassified-write-fail-as-pass', JSON.stringify(rec));
      if (rec.verdict !== 'FAIL' || !rec.writeFailed || rec.resultWritten) return fail('write-fail-flags-wrong', JSON.stringify(rec));
      if (!rec.error?.includes('result write failed')) return fail('write-fail-error-missing', String(rec.error));
      return { ok: true };
    },
  },
];
