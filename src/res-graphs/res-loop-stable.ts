/**
 * RES-LOOP-STABLE — autonomous resource-kingdom closed loop over the unified VM actuator (vm-actuator-one.ts)
 * and burst/ready state files (burst.ts), governed by graphs/policies/vm-actuator.yaml (`res_loop:` section).
 *
 * Each tick (serialized under async res-loop.lock):
 *   1. Strictly loads persisted state (leases.json · ready.json · res-loop-state.json) — fail closed on read error.
 *   2. Evaluates demand via evaluateVmDemand → starts at most 1 VM per pressure need via runVmActuatorOnce (<= max_concurrent_vms).
 *   3. Stops active VMs after idle_stop_grace_min of zero pressure/tasks (revoking permit + unregistering burst host).
 *   4. Verifies candidate new hosts with 1x real-work probe before enrolling in ready.json + routing pool (failures rejected).
 *   5. Routes pending tasks ONLY to enrolled verified hosts or active ready VMs (capacity-bounded).
 *   6. Audits invariants (0 human interventions · 0 policy violations) and persists state atomically — fail closed on write error.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  isReady, loadLeasesStrict, markReady, READY_MAX_AGE_DAYS, readyPath, receipt, requestLease,
  revokePermit, unregisterBurstHost, updateLease, type ReadyRow,
} from './burst.js';
import {
  evaluateVmDemand, parseVmActuatorPolicy, runVmActuatorOnce, vmActuatorPolicyPath,
  type VmActuatorBoundary, type VmActuatorPolicy, type VmDemandSignal,
} from './vm-actuator-one.js';

export interface ResLoopKnobs {
  readonly tickIntervalMin: number;
  readonly maxConcurrentVms: number;
  readonly maxHostSlots: number;
  readonly newHostVerifyRequired: boolean;
  readonly idleStopGraceMin: number;
  readonly horizonHours: number;
}

export interface ResLoopPolicy extends VmActuatorPolicy {
  readonly resLoop: ResLoopKnobs;
}

export function parseResLoopPolicy(text: string): ResLoopPolicy {
  const base = parseVmActuatorPolicy(text);
  const raw = parseYaml(text) as Record<string, unknown> | null;
  const rl = (raw?.res_loop ?? {}) as Record<string, unknown>;
  const posInt = (key: string): number => {
    const v = rl[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
      throw new Error(`vm-actuator policy: invalid res_loop.${key}`);
    }
    return v;
  };
  if (typeof rl.new_host_verify_required !== 'boolean') {
    throw new Error('vm-actuator policy: invalid res_loop.new_host_verify_required');
  }
  return {
    ...base,
    resLoop: {
      tickIntervalMin: posInt('tick_interval_min'),
      maxConcurrentVms: posInt('max_concurrent_vms'),
      maxHostSlots: posInt('max_host_slots'),
      newHostVerifyRequired: rl.new_host_verify_required,
      idleStopGraceMin: posInt('idle_stop_grace_min'),
      horizonHours: posInt('horizon_hours'),
    },
  };
}

export function loadResLoopPolicy(path = vmActuatorPolicyPath()): ResLoopPolicy {
  return parseResLoopPolicy(readFileSync(path, 'utf8'));
}

export interface EnrolledHost {
  readonly host: string;
  readonly enrolledAt: string;
  readonly slots: number;
  readonly realWorkPass: true;
  readonly evidence: string;
}

export interface ActiveVmEntry {
  readonly host: string;
  readonly leaseId: string;
  readonly startedAt: string;
  readonly idleSince: string | null;
}

export interface RoutedTask {
  readonly taskId: string;
  readonly host: string;
  readonly at: string;
  readonly basis: 'enrolled-host' | 'active-vm';
}

export interface ResLoopStats {
  readonly starts: number;
  readonly stops: number;
  readonly enrollments: number;
  readonly enrollRejections: number;
  readonly routed: number;
  readonly routeRefusals: number;
  readonly humanInterventions: number;
  readonly policyViolations: number;
  readonly ticks: number;
}

export interface ResLoopState {
  readonly schema: 1;
  readonly enrolledHosts: Record<string, EnrolledHost>;
  readonly activeVms: Record<string, ActiveVmEntry>;
  readonly lastTickAt: string | null;
  readonly stats: ResLoopStats;
}

export const resLoopStatePath = (root: string): string => join(root, 'res-loop-state.json');
export const resLoopEventsPath = (root: string): string => join(root, 'res-loop-events.jsonl');
export const resLoopLockPath = (root: string): string => join(root, 'res-loop.lock');

function emptyState(): ResLoopState {
  return {
    schema: 1,
    enrolledHosts: {},
    activeVms: {},
    lastTickAt: null,
    stats: {
      starts: 0, stops: 0, enrollments: 0, enrollRejections: 0,
      routed: 0, routeRefusals: 0, humanInterventions: 0, policyViolations: 0, ticks: 0,
    },
  };
}

/** Strict reader: absent → empty initial state; corrupt/unreadable → throws (fail closed). */
export function loadResLoopStateStrict(root: string): ResLoopState {
  const p = resLoopStatePath(root);
  if (!existsSync(p)) return emptyState();
  const parsed = JSON.parse(readFileSync(p, 'utf8')) as Partial<ResLoopState>;
  if (!parsed || parsed.schema !== 1 || typeof parsed.enrolledHosts !== 'object' || typeof parsed.activeVms !== 'object' || !parsed.stats) {
    throw new Error('res-loop-state.json: invalid schema');
  }
  return {
    schema: 1,
    enrolledHosts: { ...parsed.enrolledHosts },
    activeVms: { ...parsed.activeVms },
    lastTickAt: typeof parsed.lastTickAt === 'string' ? parsed.lastTickAt : null,
    stats: { ...parsed.stats },
  };
}

function loadReadyStrict(root: string): Record<string, ReadyRow> {
  const p = readyPath(root);
  if (!existsSync(p)) return {};
  const parsed = JSON.parse(readFileSync(p, 'utf8')) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('ready.json: must be a mapping');
  }
  return parsed as Record<string, ReadyRow>;
}

function saveResLoopStateAtomic(root: string, state: ResLoopState): void {
  mkdirSync(root, { recursive: true });
  const p = resLoopStatePath(root);
  const tmp = `${p}.${process.pid}.${Math.floor(Math.random() * 1e9)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 1)}\n`);
  renameSync(tmp, p);
}

function appendResLoopEventBestEffort(root: string, row: Record<string, unknown>): { ok: boolean; error?: string } {
  try {
    mkdirSync(root, { recursive: true });
    appendFileSync(resLoopEventsPath(root), `${JSON.stringify(row)}\n`);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export interface ResLoopBoundary extends VmActuatorBoundary {
  stopVm(host: string): Promise<{ ok: boolean; detail: string }> | { ok: boolean; detail: string };
  verifyNewHost(host: string): Promise<{ ok: boolean; detail: string; slots?: number }> | { ok: boolean; detail: string; slots?: number };
}

export interface CandidateHostInput {
  readonly host: string;
  readonly slots?: number;
}

export interface RouteTaskInput {
  readonly id: string;
}

export interface ResLoopTickInput {
  readonly root: string;
  readonly now: Date;
  readonly policy: ResLoopPolicy;
  readonly boundary: ResLoopBoundary;
  readonly demand: VmDemandSignal;
  readonly vmPool: readonly string[];
  readonly newHosts?: readonly CandidateHostInput[];
  readonly tasks?: readonly RouteTaskInput[];
  readonly requester?: string;
  readonly holder?: string;
  /** Optional state writer override (used by write-failure fault injection). */
  readonly writeState?: (root: string, state: ResLoopState) => void;
}

export interface ResLoopTickOutcome {
  readonly ok: boolean;
  readonly at: string;
  readonly phase: 'completed' | 'read-failed' | 'write-failed';
  readonly error?: string;
  readonly started: readonly string[];
  readonly stopped: readonly string[];
  readonly enrolled: readonly string[];
  readonly rejectedHosts: readonly string[];
  readonly routed: readonly RoutedTask[];
  readonly unroutedTaskIds: readonly string[];
  readonly duplicateBlocked: boolean;
  readonly policyViolations: readonly string[];
  readonly stats: ResLoopStats | null;
}

/** Run one autonomous RES loop tick under exclusive async res-loop.lock (fail closed on read/write faults). */
export async function runResLoopTick(input: ResLoopTickInput): Promise<ResLoopTickOutcome> {
  const at = input.now.toISOString();
  const holder = input.holder ?? `res-loop:${process.pid}:${Math.floor(Math.random() * 1e6)}`;
  const requester = input.requester ?? 'guardian-butler';
  const writeState = input.writeState ?? saveResLoopStateAtomic;
  const lockDir = resLoopLockPath(input.root);

  // Acquire exclusive async directory lock; contention → coalesced duplicateBlocked (0 duplicate starts).
  try {
    mkdirSync(input.root, { recursive: true });
    mkdirSync(lockDir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EEXIST') {
      appendResLoopEventBestEffort(input.root, { at, phase: 'completed', duplicateBlocked: true, holder });
      return {
        ok: true, at, phase: 'completed',
        started: [], stopped: [], enrolled: [], rejectedHosts: [],
        routed: [], unroutedTaskIds: (input.tasks ?? []).map(t => t.id),
        duplicateBlocked: true, policyViolations: [], stats: null,
      };
    }
    const msg = `state-write-failed: ${err instanceof Error ? err.message : String(err)}`;
    return {
      ok: false, at, phase: 'write-failed', error: msg,
      started: [], stopped: [], enrolled: [], rejectedHosts: [],
      routed: [], unroutedTaskIds: (input.tasks ?? []).map(t => t.id),
      duplicateBlocked: false, policyViolations: [], stats: null,
    };
  }

  try {
    // 1) Strict state load — fail closed on any corrupt/unreadable state file.
    let state: ResLoopState;
    let readyMap: Record<string, ReadyRow>;
    let leasesNow: ReturnType<typeof loadLeasesStrict>;
    try {
      state = loadResLoopStateStrict(input.root);
      leasesNow = loadLeasesStrict(input.root);
      readyMap = loadReadyStrict(input.root);
    } catch (e) {
      const msg = `state-read-failed: ${e instanceof Error ? e.message : String(e)}`;
      appendResLoopEventBestEffort(input.root, { at, phase: 'read-failed', error: msg });
      return {
        ok: false, at, phase: 'read-failed', error: msg,
        started: [], stopped: [], enrolled: [], rejectedHosts: [],
        routed: [], unroutedTaskIds: (input.tasks ?? []).map(t => t.id),
        duplicateBlocked: false, policyViolations: [], stats: null,
      };
    }

    const started: string[] = [];
    const stopped: string[] = [];
    const enrolled: string[] = [];
    const rejectedHosts: string[] = [];
    const routed: RoutedTask[] = [];
    const unroutedTaskIds: string[] = [];
    const violations: string[] = [];
    let duplicateBlocked = false;

    const enrolledHosts: Record<string, EnrolledHost> = { ...state.enrolledHosts };
    const activeVms: Record<string, ActiveVmEntry> = { ...state.activeVms };
    let { starts, stops, enrollments, enrollRejections, routed: routedCount, routeRefusals, humanInterventions, policyViolations, ticks } = state.stats;

    // Reconcile persisted leases into activeVms on restart (disk is SSOT).
    for (const l of leasesNow) {
      if (l.state === 'active' && !activeVms[l.host]) {
        activeVms[l.host] = { host: l.host, leaseId: l.id, startedAt: l.startedAt ?? at, idleSince: null };
      } else if ((l.state === 'stopped' || l.state === 'failed') && activeVms[l.host]?.leaseId === l.id) {
        delete activeVms[l.host];
      }
    }

    // 2) Policy + guardian demand judgment → VM start via unified actuator (vm-actuator-one.ts).
    const candidateVm = input.vmPool.find(h => !activeVms[h]) ?? null;
    const decision = evaluateVmDemand(leasesNow, input.demand, input.policy, candidateVm);
    if (decision.shouldStart && Object.keys(activeVms).length < input.policy.resLoop.maxConcurrentVms && candidateVm) {
      let targetHost = decision.targetHost ?? candidateVm;
      if (activeVms[targetHost]) targetHost = candidateVm;
      try {
        const existing = loadLeasesStrict(input.root).find(l => l.host === targetHost && (l.state === 'requested' || l.state === 'active'));
        if (!existing) {
          requestLease(input.root, {
            host: targetHost,
            ttlMin: Math.max(input.policy.resLoop.idleStopGraceMin * 2, 60),
            reason: `res-loop pressure (${decision.trigger})`,
            requester,
          }, input.now);
        }
      } catch (e) {
        const msg = `lease-write-failed: ${e instanceof Error ? e.message : String(e)}`;
        appendResLoopEventBestEffort(input.root, { at, phase: 'write-failed', error: msg });
        return {
          ok: false, at, phase: 'write-failed', error: msg,
          started, stopped, enrolled, rejectedHosts, routed,
          unroutedTaskIds: (input.tasks ?? []).map(t => t.id),
          duplicateBlocked, policyViolations: violations, stats: null,
        };
      }

      const act = await runVmActuatorOnce({
        root: input.root,
        runId: holder,
        policy: input.policy,
        signal: input.demand,
        actuator: input.boundary,
        now: input.now,
        fallbackHost: targetHost,
      });
      if (act.verdict === 'PASS' && act.host && act.leaseId) {
        activeVms[act.host] = { host: act.host, leaseId: act.leaseId, startedAt: at, idleSince: null };
        started.push(act.host);
        starts += 1;
        try {
          const row = markReady(input.root, act.host, 'ready', act.realWork.summary, input.now);
          readyMap[act.host] = row;
        } catch (e) {
          const msg = `ready-write-failed: ${e instanceof Error ? e.message : String(e)}`;
          return {
            ok: false, at, phase: 'write-failed', error: msg,
            started: [], stopped, enrolled, rejectedHosts, routed,
            unroutedTaskIds: (input.tasks ?? []).map(t => t.id),
            duplicateBlocked, policyViolations: violations, stats: null,
          };
        }
      } else if (act.duplicateStartPrevented) {
        duplicateBlocked = true;
      } else if (act.writeFailed) {
        return {
          ok: false, at, phase: 'write-failed', error: act.error ?? 'actuator-write-failed',
          started: [], stopped, enrolled, rejectedHosts, routed,
          unroutedTaskIds: (input.tasks ?? []).map(t => t.id),
          duplicateBlocked, policyViolations: violations, stats: null,
        };
      }
    }

    // 3) Idle stop: when no demand and no pending tasks for >= idle_stop_grace_min, stop active VMs cleanly.
    const idleTick = !decision.shouldStart && (input.tasks?.length ?? 0) === 0;
    for (const [host, vm] of Object.entries(activeVms)) {
      if (!idleTick) {
        activeVms[host] = { ...vm, idleSince: null };
        continue;
      }
      if (!vm.idleSince) {
        activeVms[host] = { ...vm, idleSince: at };
        continue;
      }
      const idleMs = input.now.getTime() - Date.parse(vm.idleSince);
      if (idleMs >= input.policy.resLoop.idleStopGraceMin * 60_000) {
        const stopRes = await input.boundary.stopVm(host);
        if (stopRes.ok) {
          try {
            updateLease(input.root, vm.leaseId, { state: 'stopped', stoppedAt: at, note: 'idle-stop' });
            revokePermit(input.root, host);
            unregisterBurstHost(input.root, host);
            receipt(input.root, { event: 'res-loop-vm-stopped', host, leaseId: vm.leaseId, detail: stopRes.detail }, input.now);
          } catch (e) {
            const msg = `stop-write-failed: ${e instanceof Error ? e.message : String(e)}`;
            return {
              ok: false, at, phase: 'write-failed', error: msg,
              started, stopped: [], enrolled, rejectedHosts, routed,
              unroutedTaskIds: (input.tasks ?? []).map(t => t.id),
              duplicateBlocked, policyViolations: violations, stats: null,
            };
          }
          delete activeVms[host];
          stopped.push(host);
          stops += 1;
        }
      }
    }

    // 4) New host verification & enrollment: real-work PASS required before adding to routing pool.
    for (const cand of input.newHosts ?? []) {
      if (enrolledHosts[cand.host]) continue;
      const probe = await input.boundary.verifyNewHost(cand.host);
      if (probe.ok) {
        const slots = Math.max(1, Math.min(input.policy.resLoop.maxHostSlots, probe.slots ?? cand.slots ?? 2));
        try {
          const row = markReady(input.root, cand.host, 'ready', probe.detail, input.now);
          readyMap[cand.host] = row;
          receipt(input.root, { event: 'res-loop-host-enrolled', host: cand.host, slots, detail: probe.detail }, input.now);
        } catch (e) {
          const msg = `enroll-write-failed: ${e instanceof Error ? e.message : String(e)}`;
          return {
            ok: false, at, phase: 'write-failed', error: msg,
            started, stopped, enrolled: [], rejectedHosts, routed,
            unroutedTaskIds: (input.tasks ?? []).map(t => t.id),
            duplicateBlocked, policyViolations: violations, stats: null,
          };
        }
        enrolledHosts[cand.host] = {
          host: cand.host, enrolledAt: at, slots, realWorkPass: true, evidence: probe.detail,
        };
        enrolled.push(cand.host);
        enrollments += 1;
      } else {
        try {
          const row = markReady(input.root, cand.host, 'failed', probe.detail, input.now);
          readyMap[cand.host] = row;
          receipt(input.root, { event: 'res-loop-host-rejected', host: cand.host, detail: probe.detail }, input.now);
        } catch (e) {
          const msg = `reject-write-failed: ${e instanceof Error ? e.message : String(e)}`;
          return {
            ok: false, at, phase: 'write-failed', error: msg,
            started, stopped, enrolled: [], rejectedHosts: [], routed,
            unroutedTaskIds: (input.tasks ?? []).map(t => t.id),
            duplicateBlocked, policyViolations: violations, stats: null,
          };
        }
        rejectedHosts.push(cand.host);
        enrollRejections += 1;
      }
    }

    // 5) Assignment routing: ONLY verified enrolled hosts + active ready VMs.
    const pool: Array<{ host: string; remaining: number; basis: 'enrolled-host' | 'active-vm' }> = [];
    for (const h of Object.values(enrolledHosts).sort((a, b) => a.host.localeCompare(b.host))) {
      if (h.realWorkPass && isReady(input.root, h.host, READY_MAX_AGE_DAYS, input.now)) {
        pool.push({ host: h.host, remaining: h.slots, basis: 'enrolled-host' });
      }
    }
    for (const vm of Object.values(activeVms).sort((a, b) => a.host.localeCompare(b.host))) {
      if (isReady(input.root, vm.host, READY_MAX_AGE_DAYS, input.now)) {
        pool.push({ host: vm.host, remaining: input.policy.resLoop.maxHostSlots, basis: 'active-vm' });
      }
    }
    let cursor = 0;
    for (const task of input.tasks ?? []) {
      let assigned = false;
      for (let tries = 0; tries < pool.length; tries++) {
        const slot = pool[(cursor + tries) % pool.length]!;
        if (slot.remaining > 0) {
          slot.remaining -= 1;
          cursor = (cursor + tries + 1) % pool.length;
          routed.push({ taskId: task.id, host: slot.host, at, basis: slot.basis });
          routedCount += 1;
          assigned = true;
          break;
        }
      }
      if (!assigned) {
        unroutedTaskIds.push(task.id);
        routeRefusals += 1;
      }
    }

    // 6) Policy invariant audit.
    if (Object.keys(activeVms).length > input.policy.resLoop.maxConcurrentVms) {
      violations.push(`active-vms-exceeds-cap:${Object.keys(activeVms).length}>${input.policy.resLoop.maxConcurrentVms}`);
    }
    for (const r of routed) {
      const okEnrolled = r.basis === 'enrolled-host' && enrolledHosts[r.host]?.realWorkPass === true;
      const okVm = r.basis === 'active-vm' && Boolean(activeVms[r.host]);
      if (!okEnrolled && !okVm) violations.push(`unverified-route:${r.host}`);
    }
    if (input.policy.resLoop.newHostVerifyRequired) {
      for (const h of Object.values(enrolledHosts)) {
        if (!h.realWorkPass || readyMap[h.host]?.state !== 'ready') violations.push(`unverified-enroll:${h.host}`);
      }
    }
    policyViolations += violations.length;
    ticks += 1;

    const nextState: ResLoopState = {
      schema: 1,
      enrolledHosts,
      activeVms,
      lastTickAt: at,
      stats: {
        starts, stops, enrollments, enrollRejections,
        routed: routedCount, routeRefusals, humanInterventions, policyViolations, ticks,
      },
    };

    // 7) Durable write — fail closed if persisting state or audit log fails.
    try {
      writeState(input.root, nextState);
      const ev = appendResLoopEventBestEffort(input.root, {
        at, phase: 'completed',
        decision: { shouldStart: decision.shouldStart, trigger: decision.trigger },
        started, stopped, enrolled, rejectedHosts,
        routedCount: routed.length, unroutedCount: unroutedTaskIds.length,
        duplicateBlocked, policyViolations: violations,
      });
      if (!ev.ok) throw new Error(ev.error ?? 'event-append-failed');
    } catch (e) {
      const msg = `state-write-failed: ${e instanceof Error ? e.message : String(e)}`;
      appendResLoopEventBestEffort(input.root, { at, phase: 'write-failed', error: msg });
      return {
        ok: false, at, phase: 'write-failed', error: msg,
        started: [], stopped: [], enrolled: [], rejectedHosts: [],
        routed: [], unroutedTaskIds: (input.tasks ?? []).map(t => t.id),
        duplicateBlocked, policyViolations: violations, stats: null,
      };
    }

    return {
      ok: true, at, phase: 'completed',
      started, stopped, enrolled, rejectedHosts, routed, unroutedTaskIds,
      duplicateBlocked, policyViolations: violations, stats: nextState.stats,
    };
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
}
