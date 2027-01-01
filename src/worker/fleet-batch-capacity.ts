import { batchRoomPolicy, type BatchRoomPolicy } from './batch-room.js';
import { atLeast, workLimits, type WorkLimits } from './work-limits.js';
import { existsSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { workerFleetPolicyPath } from './fleet.js';
import { withOpsValuesText } from '../kit/ops-values/live.js';

// ---------- policy (graphs/policies/worker-fleet.yaml `batch:`) ----------

export interface FleetBatchPolicy {
  /** RSS of one idle capsule process (MiB). */
  readonly capsuleRssMb: number;
  /** What one capsule's test run adds at its peak (MiB). */
  readonly testPeakMb: number;
  /** RAM kept for the OS and the parent (MiB) — never handed to capsules. */
  readonly osReserveMb: number;
  /** Shared server-level body slice limits; absent in older fixture policies. */
  readonly bodyServerRoomMb?: number;
  readonly bodyServerTasksMax?: number;
  /** CPU cores one capsule needs. */
  readonly cpuPerCapsule: number;
  /** FLEET-GATE-RESERVE: on a host with at least `minCpus` cores, `cpus` cores no capsule may take — the gates' (pregate · ratchet ·
   *  tsc) room · absent = none (a small single machine keeps every core). */
  readonly gateReserve?: { readonly minCpus: number; readonly cpus: number };
  readonly pollMs: number;
  /** FLEET-BATCH-SLOT-WAIT-REMEASURE: a local batch that finds no room waits up to `maxMin`, re-measuring the host every
   *  `remeasureSec`, and starts lanes as room appears · absent = refuse at once (the old one-shot measure). */
  readonly slotWait?: { readonly maxMin: number; readonly remeasureSec: number };
  readonly goalTimeoutMin: number;
  /** goal_timeout_min before the shared body time raised it · absent = not raised. */
  readonly ownTimeoutMin?: number;
  /** BATCH-ROOM: who gives way while bodies run · absent = nobody. */
  readonly room?: BatchRoomPolicy;
  readonly dominantPhaseCutMin?: number;
  /** Time reserved inside the wallclock cap for stopping, ledger writes and salvage. */
  readonly wallclockFinalizeReserveMs?: number;
  /** true: on the declared HQ host heavy children are placed elsewhere or refused, never run locally. */
  readonly refuseLocalOnHq: boolean;
  /** ELAN-LIGHT-BODY-SLOTS: bodies whose work is a model's (document · data · media work graphs — no build, no test run) — their own
   *  RSS, no test peak, and no CPU share (the host's load does not gate them; RAM and LLM still do) · absent = every body
   *  is a code capsule. */
  /** RAIL-CANARY-SHORT: this batch is one probe goal (probeBatchPolicy). */
  readonly probe?: true;
  /** Every goal of this batch answers in words (wordsBatchPolicy). */
  readonly words?: true;
  readonly lightBodies?: { readonly kinds: readonly string[]; readonly capsuleRssMb: number };
}

const posInt = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
const nonNeg = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Parse the `batch:` block of the worker-fleet policy. Every missing or bad key is listed — the batch never runs on a guess. */
export function parseFleetBatchPolicy(text: string): { policy: FleetBatchPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let raw: Record<string, unknown> = {};
  try {
    const doc = parseYaml(text) as { batch?: unknown } | null;
    if (doc?.batch && typeof doc.batch === 'object') raw = doc.batch as Record<string, unknown>;
    else errors.push('batch: a mapping is required');
  } catch (error) {
    errors.push(`batch: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (Object.hasOwn(raw, 'max_parallel')) errors.push('batch.max_parallel: unsupported; remove this setting and use RAM, CPU and LLM capacity');
  const need = <T>(key: string, v: T | null, what: string): T => { if (v === null) errors.push(`batch.${key}: ${what}`); return v as T; };
  const p = {
    capsuleRssMb: need('capsule_rss_mb', posInt(raw.capsule_rss_mb), 'a positive integer is required'),
    testPeakMb: need('test_peak_mb', nonNeg(raw.test_peak_mb), 'a number ≥ 0 is required'),
    osReserveMb: need('os_reserve_mb', nonNeg(raw.os_reserve_mb), 'a number ≥ 0 is required'),
    ...(raw.body_server_room_mb === undefined ? {} : { bodyServerRoomMb: need('body_server_room_mb', posInt(raw.body_server_room_mb), 'a positive integer is required') }),
    ...(raw.body_server_tasks_max === undefined ? {} : { bodyServerTasksMax: need('body_server_tasks_max', posInt(raw.body_server_tasks_max), 'a positive integer is required') }),
    cpuPerCapsule: need('cpu_per_capsule', typeof raw.cpu_per_capsule === 'number' && raw.cpu_per_capsule > 0 ? raw.cpu_per_capsule : null, 'a number > 0 is required'),
    ...(raw.gate_reserve === undefined ? {} : (() => {
      const g = (raw.gate_reserve ?? {}) as Record<string, unknown>;
      const minCpus = nonNeg(g.min_cpus); const cpus = nonNeg(g.cpus);
      if (minCpus === null) errors.push('batch.gate_reserve.min_cpus: a number ≥ 0 is required');
      if (cpus === null) errors.push('batch.gate_reserve.cpus: a number ≥ 0 is required');
      return minCpus === null || cpus === null ? {} : { gateReserve: { minCpus, cpus } };
    })()),
    pollMs: need('poll_ms', posInt(raw.poll_ms), 'a positive integer is required'),
    ...(raw.slot_wait === undefined ? {} : (() => {
      const w = (raw.slot_wait ?? {}) as Record<string, unknown>;
      const maxMin = nonNeg(w.max_min); const remeasureSec = posInt(w.remeasure_sec);
      if (maxMin === null) errors.push('batch.slot_wait.max_min: a number ≥ 0 is required');
      if (remeasureSec === null) errors.push('batch.slot_wait.remeasure_sec: a positive integer is required');
      return maxMin === null || remeasureSec === null ? {} : { slotWait: { maxMin, remeasureSec } };
    })()),
    goalTimeoutMin: need('goal_timeout_min', posInt(raw.goal_timeout_min), 'a positive integer is required'),
    ...(raw.room === undefined ? {} : (() => {
      const r = (raw.room ?? {}) as Record<string, unknown>;
      const room = { longPercent: nonNeg(r.long_percent), memoryFloorMb: nonNeg(r.memory_floor_mb), memoryBodyMb: nonNeg(r.memory_body_mb), checkSec: posInt(r.check_sec) };
      if (Object.values(room).some(v => v === null) || room.longPercent! > 100) { errors.push('batch.room: long_percent (0–100), memory_floor_mb, memory_body_mb and check_sec are required numbers'); return {}; }
      return { room: room as BatchRoomPolicy };
    })()),
    ...(raw.dominant_phase_cut_min === undefined ? {} : {
      dominantPhaseCutMin: need('dominant_phase_cut_min', posInt(raw.dominant_phase_cut_min), 'a positive integer is required'),
    }),
    ...(raw.wallclock_finalize_reserve_ms === undefined ? {} : (() => {
      const reserve = nonNeg(raw.wallclock_finalize_reserve_ms);
      if (reserve === null) errors.push('batch.wallclock_finalize_reserve_ms: a number ≥ 0 is required');
      else if (reserve >= Number(raw.goal_timeout_min) * 60_000) errors.push('batch.wallclock_finalize_reserve_ms: must be less than goal_timeout_min');
      return reserve === null ? {} : { wallclockFinalizeReserveMs: reserve };
    })()),
    ...(raw.light_bodies === undefined ? {} : (() => {
      const l = (raw.light_bodies ?? {}) as Record<string, unknown>;
      const kinds = Array.isArray(l.kinds) && l.kinds.length && l.kinds.every(k => typeof k === 'string' && k) ? (l.kinds as string[]) : null;
      const rss = posInt(l.capsule_rss_mb);
      if (!kinds) errors.push('batch.light_bodies.kinds: a non-empty list of deliverable kinds is required');
      if (rss === null) errors.push('batch.light_bodies.capsule_rss_mb: a positive integer is required');
      return kinds && rss !== null ? { lightBodies: { kinds, capsuleRssMb: rss } } : {};
    })()),
    refuseLocalOnHq: need('refuse_local_on_hq', typeof raw.refuse_local_on_hq === 'boolean' ? raw.refuse_local_on_hq : null, 'true or false is required'),
  };
  return errors.length > 0 ? { policy: null, errors } : { policy: p, errors };
}

/** TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER ②: a batch whose every goal names its own wallclock (`timeoutMin` · the review-reject repair
 *  owner computes it from the PR's core findings and files) runs under the largest of them instead of the one policy cap — the
 *  finalize reserve must still fit inside it (else the policy cap stays). Pure. */
export function batchGoalTimeout(policy: FleetBatchPolicy, goals: readonly { readonly timeoutMin?: number }[], limits: WorkLimits = workLimits()): FleetBatchPolicy {
  const own = goals.map((g) => g.timeoutMin);
  if (!own.length || own.some((m) => typeof m !== 'number' || !Number.isInteger(m) || m < 1)) return policy;
  const asked = Math.max(...(own as number[])), min = atLeast(asked, 'body_wall_min', limits);
  if ((policy.wallclockFinalizeReserveMs ?? 0) >= min * 60_000) return policy; // not-policy: minutes → ms
  return { ...policy, goalTimeoutMin: min, ownTimeoutMin: asked };
}

/** RAIL-CANARY-SHORT: the install canary is one goal that writes one line. On 12-23 it waited 7 minutes on minih for idle cores while every
 *  next install waited for it. One probe goal takes its seat whatever the load reads. RAM still counts, and two goals are ordinary work. */
export function probeBatchPolicy(policy: FleetBatchPolicy, goals: readonly { readonly probe?: boolean }[]): FleetBatchPolicy {
  return goals.length === 1 && goals[0]!.probe ? { ...policy, probe: true } : policy;
}

export function loadFleetBatchPolicy(path = workerFleetPolicyPath()): FleetBatchPolicy {
  if (!existsSync(path)) throw new Error(`worker-fleet policy missing: ${path}`);
  const parsed = parseFleetBatchPolicy(withOpsValuesText('worker-fleet.yaml', readFileSync(path, 'utf8')));
  if (!parsed.policy) throw new Error(parsed.errors.join('; '));
  const { room, goalTimeoutMin: own } = parsed.policy;
  return { ...parsed.policy, goalTimeoutMin: atLeast(own, 'body_wall_min'), ownTimeoutMin: own, ...(room ? { room: batchRoomPolicy(room) } : {}) };
}

// ---------- slots ----------

export interface BatchHost {
  readonly hostname: string;
  /** Total RAM in MiB; null when the host fact only reports available RAM (then the OS reserve comes off the available RAM). */
  readonly totalRamMb: number | null;
  /** RAM the OS says is available now (MiB). */
  readonly freeRamMb: number;
  readonly cpus: number;
  /** 1-minute load average — a busy host (pregate · other capsules) gives fewer CPU slots. */
  readonly load1?: number;
  /** When these numbers were measured · absent = unknown. */
  readonly measuredAt?: string;
}

export type SlotLimit = 'ram' | 'cpu' | 'llm';

export interface BatchSlots {
  readonly slots: number;
  readonly ramSlots: number;
  readonly cpuSlots: number;
  /** null = no LLM ceiling known (not limiting). */
  readonly llmSlots: number | null;
  readonly limitedBy: SlotLimit;
  readonly perCapsuleMb: number;
  readonly usableRamMb: number;
}

/** Pure: how many capsules may run at once. RAM: (min(total − reserve, available)) ÷ (capsule rss + test peak) —
 *  16 GiB → 3 · 32 GiB → 8 with the policy's 450 + 3100 MiB and 4096 MiB reserve. CPU: (cores − load) ÷ cores per capsule. */
export function batchSlots(host: BatchHost, policy: FleetBatchPolicy, llmSlots: number | null = null, deliverable: string | null = null): BatchSlots {
  const light = deliverable !== null && !!policy.lightBodies?.kinds.includes(deliverable);
  const perCapsuleMb = light ? policy.lightBodies!.capsuleRssMb : policy.words ? policy.lightBodies?.capsuleRssMb ?? policy.capsuleRssMb : policy.capsuleRssMb + policy.testPeakMb;
  const usableRamMb = Math.max(0, host.totalRamMb === null ? host.freeRamMb - policy.osReserveMb : Math.min(host.totalRamMb - policy.osReserveMb, host.freeRamMb));
  const ramSlots = Math.floor(usableRamMb / perCapsuleMb);
  // FLEET-GATE-RESERVE (12-06 msb1 load 108–128 on 32 cores: 16 nested decompose batches each saw idle cores — gates timed out):
  // the reserved cores are never handed to capsules, whatever the load reads now.
  const reserve = policy.gateReserve && host.cpus >= policy.gateReserve.minCpus ? policy.gateReserve.cpus : 0;
  const cpuSlots = Math.floor(Math.max(0, host.cpus - reserve - Math.max(0, host.load1 ?? 0)) / policy.cpuPerCapsule);
  const llm = llmSlots === null ? null : Math.max(0, Math.floor(llmSlots));
  // a light body waits on a model, not on this host's cores — the load never gates it (RAM · llm still do)
  const candidates: [SlotLimit, number][] = [['ram', ramSlots], ...(light || policy.words || policy.probe ? [] : [['cpu', cpuSlots] as [SlotLimit, number]]), ...(llm === null ? [] : [['llm', llm] as [SlotLimit, number]])];
  let [limitedBy, slots] = candidates[0]!;
  for (const [k, n] of candidates.slice(1)) if (n < slots) { limitedBy = k; slots = n; }
  return { slots, ramSlots, cpuSlots, llmSlots: llm, limitedBy, perCapsuleMb, usableRamMb };
}

/** WORDS-DO-NOT-WAIT-FOR-A-CORE. The rule of a light body was never asked by the door that starts bodies on a server: it did not say what its goals give. 12-29: a member that only read and
 *  answered, 62 s of work, waited 8 minutes for a free core on a server with 25 GB free, and another one 10 minutes. A batch with one goal that writes code keeps waiting for cores. */
export function wordsBatchPolicy(policy: FleetBatchPolicy, bodies: readonly { readonly ok: boolean; readonly code?: boolean }[]): FleetBatchPolicy {
  return bodies.length > 0 && bodies.every(b => b.ok && b.code === false) ? { ...policy, words: true } : policy;
}

/** Subagents use the pool's in-process price; code goals additionally reserve the existing test peak. */
export function subagentBatchPolicy(policy: FleetBatchPolicy, code: boolean,
  pool: import('./fleet-pool.js').FleetPoolPolicy): FleetBatchPolicy {
  const body = pool.bodies['in-process'];
  return { ...policy, capsuleRssMb: body.rssMb, cpuPerCapsule: body.cpu,
    osReserveMb: pool.osReserveMb, testPeakMb: code ? policy.testPeakMb : 0, lightBodies: undefined };
}
