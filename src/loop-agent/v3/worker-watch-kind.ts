import type { WorkerCensus } from '../../worker/census.js';
import { stallSignals, type WorkerProfile } from '../../worker/profile.js';
import { WORKER_KINDS } from '../../nexus/worker-registry/types.js';
import type { AgentBody, AgentPorts, Observation } from '../runtime.js';
import type { AgentCard } from '../card.js';
import { withHandActionLease } from '../../kit/elan-resident/hand-action-lease.js';
import { resolve } from 'node:path';
import { mkdirSync, realpathSync } from 'node:fs';

// Process-local exclusion remains effective even if a renewable SQLite lease expires
// while the event loop is stalled. A lease is not a cross-process fencing token.
// (restartingSeats below belongs to dispatchWorkerDoor's process-local layer from #46648.)
const restartingLeaseKeys = new Set<string>();

class WorkerRestartDeferred extends Error {}

export async function guardedWorkerRestart(root: string, seat: string, now: Date, restart: () => Promise<void>): Promise<void> {
  const key = seat.trim().toUpperCase();
  // Match the lease's root/seat scope: independent state roots must not block each other.
  mkdirSync(root, { recursive: true });
  const localKey = JSON.stringify([realpathSync(resolve(root)), key]);
  if (restartingLeaseKeys.has(localKey)) throw new WorkerRestartDeferred(`${key}: worker restart already in progress`);
  restartingLeaseKeys.add(localKey);
  try {
    const lease = await withHandActionLease(root, key, now, restart);
    if (!lease.acquired) {
      // Only a held lease is contention; an unavailable store is a real failure.
      if (lease.reason === `${key}: hand action lease is held`) throw new WorkerRestartDeferred(lease.reason);
      throw new Error(lease.reason);
    }
  } finally {
    restartingLeaseKeys.delete(localKey);
  }
}

async function readLiveCensus(now?: number): Promise<WorkerCensus> {
  const { liveWorkerCensus } = await import('../../worker/census.js');
  return liveWorkerCensus({ now });
}

export interface WorkersTarget {
  readonly kind: readonly string[];
  readonly state: readonly string[];
  readonly after_min: number;
  readonly door: 'restart' | 'stop' | 'card';
  readonly act?: string;
}

/** Reject malformed policy rather than broadening a supervisor's authority. */
export function parseWorkersTarget(value: unknown): WorkersTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('workers must be a mapping');
  const raw = value as Record<string, unknown>;
  const fields = ['kind', 'state', 'after_min', 'door', 'act'];
  if (Object.keys(raw).some(key => !fields.includes(key))) throw new Error('workers: unknown field');
  if (!Array.isArray(raw.kind) || raw.kind.length === 0 || raw.kind.some(kind => typeof kind !== 'string' || !WORKER_KINDS.includes(kind as never))) throw new Error('workers.kind: invalid worker kind');
  if (!Array.isArray(raw.state) || raw.state.length === 0 || raw.state.some(state => !['stalled', 'orphan', 'dead', 'needs-approval'].includes(state))) throw new Error('workers.state: invalid supervision state');
  if (typeof raw.after_min !== 'number' || !Number.isFinite(raw.after_min) || raw.after_min < 0) throw new Error('workers.after_min must be non-negative');
  if (raw.door !== 'restart' && raw.door !== 'stop' && raw.door !== 'card') throw new Error('workers.door: invalid contract door');
  if (typeof raw.act !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(raw.act)) throw new Error('workers.act: invalid action');
  return { kind: raw.kind as string[], state: raw.state as string[], after_min: raw.after_min, door: raw.door, act: raw.act };
}

export interface WorkerWatchDoors {
  readonly restart: (id: string, expectedSeat?: string) => Promise<void>;
  readonly stop: (id: string) => Promise<void>;
  readonly card: (id: string) => Promise<void>;
}

/** Select only facts represented in the census; an unknown parent is not proof of death. */
export function selectWorkerTargets(census: WorkerCensus, target: WorkersTarget, now: number): WorkerProfile[] {
  if (!Number.isFinite(target.after_min) || target.after_min < 0) throw new Error('workers.after_min must be non-negative');
  if (census.sourceErrors.some(error => error.startsWith('WorkerRegistryStore:'))) throw new Error('worker registry census unavailable');
  const byId = new Map(census.profiles.flatMap(profile => [[profile.id, profile] as const, ...(profile.registryId ? [[profile.registryId, profile] as const] : [])]));
  const stalled = new Set(stallSignals(census.profiles, new Set()).signals.map(profile => profile.id));
  return census.profiles.filter(profile => {
    if (!profile.kind || !target.kind.includes(profile.kind)) return false;
    // The existing restart door is the hand's same-session seat control, not a registry state update.
    if (target.door === 'restart' && (!profile.seat || !profile.address)) return false;
    const dead = profile.state === 'done' || profile.state === 'failed';
    const parent = profile.parent ? byId.get(profile.parent) : undefined;
    const orphan = !dead && !!parent && (parent.state === 'done' || parent.state === 'failed');
    const matching = target.state.some(state => state === 'dead' ? dead : state === 'orphan' ? orphan : state === 'stalled' ? stalled.has(profile.id) : profile.state === state || profile.reportedState === state);
    if (!matching) return false;
    const since = profile.reportedState === 'needs-approval' || profile.reportedState === 'stalled' ? profile.stateSince ?? null : profile.heartbeatAt;
    return target.after_min === 0 || (since !== null && now - since >= target.after_min * 60_000);
  });
}

export interface WorkerWatchDeps {
  readonly census: (now: number) => Promise<WorkerCensus>;
  readonly doors: WorkerWatchDoors;
}

/** Live controls use existing worker/seat doors; unsupported workers fail rather than recording a fictitious action. */
export function liveWorkerWatchDeps(card: AgentCard, ports: AgentPorts, stateRoot: string, census: (now?: number) => Promise<WorkerCensus> = readLiveCensus, boundary?: { now?: () => Date; restart?: import('./tab-health-kind.js').TabHealthDeps['restart'] }): WorkerWatchDeps {
  return {
    census,
    doors: {
      async restart(id, expectedSeat) {
        const profile = (await census()).profiles.find(p => p.id === id);
        if (!profile?.seat || !profile.address || (expectedSeat && profile.seat !== expectedSeat)) throw new Error(`${id}: no restartable seat and address in census`);
        const { liveTabHealthDeps } = await import('./tab-health-kind.js');
        const now = boundary?.now?.() ?? new Date();
        await guardedWorkerRestart(stateRoot, profile.seat, now, async () => {
          const restart = boundary?.restart ?? liveTabHealthDeps({ stateRoot, card }).restart;
          const result = await restart(profile.seat!, { seat: profile.seat!, reasons: ['stalled'], working: false, session: null, pane: profile.address!, cls: 'stale-build' }, now);
          if (!result.ok) throw new Error(result.line);
        });
      },
      async stop(id) {
        const [{ WorkerRegistryStore }, { nexusRootDir }, { join }, { createWorkerFleet }, { createHandFleetDriver, elsSocketRequester }] = await Promise.all([
          import('../../nexus/worker-registry/store.js'), import('../../nexus/paths.js'), import('node:path'), import('../../worker/fleet.js'), import('../../worker/fleet-hand.js'),
        ]);
        const store = new WorkerRegistryStore(join(nexusRootDir(), 'worker-registry.sqlite'));
        try {
          const profile = (await census()).profiles.find(p => p.id === id);
          const result = await createWorkerFleet({ store, drivers: [createHandFleetDriver(elsSocketRequester())] }).stop(profile?.registryId ?? id, 'orphaned worker');
          if (!result.ok) throw new Error(result.refused);
        } finally { store.close(); }
      },
      async card(id) {
        ports.post(`worker-approval:${id}`, card.supervisor, `[${card.name}] ${id}: worker approval is overdue`, 'request');
      },
    },
  };
}

// Bodies and injected runners can be created independently in the same process.
// Reserve the actual seat, not the body or worker id, until the restart settles.
const restartingSeats = new Set<string>();

async function dispatchWorkerDoor(profile: WorkerProfile, target: WorkersTarget, doors: WorkerWatchDoors): Promise<void> {
  if (target.door !== 'restart') {
    await doors[target.door](profile.id);
    return;
  }
  const key = profile.seat!;
  // Contention is deferral, not failure: the runtime retries without cooldown, streak or parking.
  if (restartingSeats.has(key)) throw new WorkerRestartDeferred(`${key}: worker restart already in progress`);
  restartingSeats.add(key);
  try {
    await doors.restart(profile.id, profile.seat!);
  } finally {
    restartingSeats.delete(key);
  }
}

/** Compose the shared census observer with an existing body; the shell still owns rights, HOLD and cooldown. */
export function createWorkerWatchBody(base: AgentBody, target: WorkersTarget, deps: WorkerWatchDeps): AgentBody {
  if (!target.act) throw new Error('workers.act is required');
  const action = target.act;
  const prefix = 'worker:';
  const original = base.actions[action];
  let originalObservation: Observation | null = null;
  let selected: WorkerProfile[] = [];
  return {
    ...base,
    async observe(ctx) {
      originalObservation = await base.observe(ctx);
      selected = selectWorkerTargets(await deps.census(ctx.now.getTime()), target, ctx.now.getTime());
      return { ...originalObservation, subjects: [...originalObservation.subjects, ...selected.map(p => ({ id: `${prefix}${p.id}`, kind: 'worker', summary: `${p.id}: ${p.state}` }))] };
    },
    plan(_obs, ctx) {
      if (!originalObservation) return [];
      return [...base.plan(originalObservation, ctx), ...selected.map(p => ({ action, target: `${prefix}${p.id}`, why: `workers ${target.state.join(',')} · ${target.door}` }))];
    },
    actions: {
      ...base.actions,
      [action]: {
        describe: original?.describe ?? `workers ${target.door}`,
        ...(original?.cooldownMin ? { cooldownMin: original.cooldownMin } : {}),
        async run(id, ctx) {
          if (!id.startsWith(prefix)) return original ? original.run(id, ctx) : { ok: false, line: `${id}: not a worker target` };
          const workerId = id.slice(prefix.length);
          const fresh = selectWorkerTargets(await deps.census(ctx.now.getTime()), target, ctx.now.getTime());
          const profile = fresh.find(p => p.id === workerId);
          if (!profile) return { ok: false, line: `${workerId}: no longer matches workers policy` };
          try {
            await dispatchWorkerDoor(profile, target, deps.doors);
          } catch (error) {
            if (error instanceof WorkerRestartDeferred) return { ok: false, deferred: true, line: error.message };
            throw error;
          }
          return { ok: true, line: `${target.door}:${workerId}` };
        },
      },
    },
  };
}

/** The control boundary is injected so simulation and the live runner use the same selection. */
export async function runWorkerWatch(input: {
  readonly target: WorkersTarget;
  readonly doors: WorkerWatchDoors;
  readonly now: number;
  readonly census?: () => Promise<WorkerCensus>;
}): Promise<readonly WorkerProfile[]> {
  const census = await (input.census ?? (() => readLiveCensus(input.now)))();
  const targets = selectWorkerTargets(census, input.target, input.now);
  const dispatched: WorkerProfile[] = [];
  for (const target of targets) {
    try {
      await dispatchWorkerDoor(target, input.target, input.doors);
      dispatched.push(target);
    } catch (error) {
      // An in-flight seat is a skip for this run, not a failure; other errors propagate.
      if (!(error instanceof WorkerRestartDeferred)) throw error;
    }
  }
  return dispatched;
}
