/**
 * ELAN-HSC-POOL-5: Adapt stem cells to the existing unified fleet pool (`src/worker/fleet-pool.ts`).
 * Maps hematopoiesis cells onto `BodyFact` rows, refuses `refuse_hosts` (HQ) placement outright,
 * leases non-HQ cells through `createFleetPool`, and runs release resets (`resetCell`).
 */
import {
  createFleetPool,
  loadFleetPoolPolicy,
  placeTask,
  type AttemptContext,
  type BodyFact,
  type BodyKind,
  type FleetPool,
  type FleetPoolPolicy,
  type FleetPoolSnapshot,
  type LaunchAnswer,
  type PoolEnvelope,
  type PoolEvent,
  type PoolNotification,
  type TaskResult,
} from '../../worker/fleet-pool.js';
import {
  loadStemPolicy,
  planHematopoiesis,
  resetCell,
  type Differentiation,
  type PoolPlan,
  type ResetOutcome,
  type ResetStepFn,
  type StemCell,
  type StemJob,
  type StemPolicy,
} from './index.js';

export function isEligibleStemHost(cell: StemCell, policy: StemPolicy): boolean {
  return policy.hosts.includes(cell.hostClass) && !policy.refuseHosts.includes(cell.hostClass);
}

export function bodyKindForCell(cell: StemCell): BodyKind {
  if (cell.lineage === 'pwa-build' || cell.lineage === 'sim') return 'pod';
  if (cell.lineage === 'browser') return 'hetero-cli';
  return 'child-harness';
}

/** Convert a hematopoiesis cell into a `BodyFact` for `src/worker/fleet-pool.ts`; HQ/refused hosts get an active new-work hold. */
export function cellToBodyFact(
  cell: StemCell,
  opts: {
    readonly policy?: StemPolicy;
    readonly universe?: string;
    readonly kind?: BodyKind;
    readonly online?: boolean;
  } = {},
): BodyFact {
  const policy = opts.policy ?? loadStemPolicy();
  const eligible = isEligibleStemHost(cell, policy);
  const kind = opts.kind ?? bodyKindForCell(cell);
  const freeSlots = Math.max(0, policy.maxJobsPerCell - cell.jobs);
  return {
    id: cell.id,
    kind,
    host: cell.host,
    universe: opts.universe ?? 'prod',
    online: opts.online ?? true,
    ...(eligible ? {} : { newWorkHold: `host ${cell.host} (${cell.hostClass}) refused by hematopoiesis refuse_hosts` }),
    ...(kind === 'hetero-cli'
      ? { cli: 'codex' as const, payer: 'openai-codex', cpus: Math.max(1, freeSlots), ramTotalMb: 16384, ramFreeMb: 8192 }
      : { freeSlots }),
  };
}

export interface LiveStemPoolOptions {
  readonly captain?: string;
  readonly universe?: string;
  readonly policy?: StemPolicy;
  readonly fleetPolicy?: FleetPoolPolicy;
  readonly getCells: () => readonly StemCell[];
  readonly runCell: (cell: StemCell, env: PoolEnvelope, ctx: AttemptContext) => Promise<TaskResult>;
  readonly resetStep?: ResetStepFn;
  readonly onLedger?: (row: Record<string, unknown>) => void;
  readonly onNotify?: (n: PoolNotification) => void;
  readonly onEvent?: (e: PoolEvent) => void;
  readonly now?: () => number;
}

export interface StemLeaseRequest {
  readonly jobs: readonly StemJob[];
  readonly signals?: Readonly<Record<string, number>>;
  readonly history?: readonly Differentiation[];
  readonly lastDemandMs?: number | null;
  readonly payer?: string | null;
  readonly placeClass?: string;
}

export interface StemLeaseResult {
  readonly plan: PoolPlan;
  readonly refusedHq: readonly { readonly cellId: string; readonly host: string; readonly hostClass: string; readonly why: string }[];
  readonly launched: readonly LaunchAnswer[];
  readonly notifications: readonly PoolNotification[];
  readonly resets: readonly ResetOutcome[];
  readonly events: readonly PoolEvent[];
  readonly snapshot: FleetPoolSnapshot;
}

/**
 * Bind hematopoiesis pool planning to an in-process `createFleetPool` supervisor instance:
 * - HQ / `refuse_hosts` cells are refused during both planning (`planHematopoiesis`) and placement (`placeTask` / `newWorkHold`).
 * - Eligible fleet/spot cells are leased via `createFleetPool` and reset via `resetCell` upon completion.
 */
export function createLiveStemPool(opts: LiveStemPoolOptions) {
  const policy = opts.policy ?? loadStemPolicy();
  const fleetPolicy = opts.fleetPolicy ?? loadFleetPoolPolicy();
  const universe = opts.universe ?? 'prod';
  const captain = opts.captain ?? 'elan-stem-fleet';
  const now = opts.now ?? Date.now;
  const store = new Map<string, string>();
  const notifications: PoolNotification[] = [];
  const events: PoolEvent[] = [];
  const held = new Set<string>();
  const resetOwner = Symbol('stem reset owner');

  const cellById = () => new Map(opts.getCells().map((c) => [c.id, c]));

  const pool = createFleetPool({
    captain,
    policy: fleetPolicy,
    deliver: (n) => {
      notifications.push(n);
      opts.onNotify?.(n);
    },
    ports: {
      now,
      bodies: () => opts.getCells().map((c) => ({
        ...cellToBodyFact(c, { policy, universe }),
        ...(held.has(c.id) ? { newWorkHold: 'Body is running, resetting, or quarantined' } : {}),
      })),
      account: (payer) => ({ concurrency: fleetPolicy.accountConcurrency[payer] ?? null, factor: 1 }),
      store: (key, content) => {
        store.set(key, content);
        return `store://${key}`;
      },
      event: (ev) => {
        events.push(ev);
        opts.onEvent?.(ev);
      },
      run: async (env, body, ctx) => {
        const cell = cellById().get(body.id);
        if (!cell) throw new Error(`stem cell ${body.id} missing from live pool`);
        if (!isEligibleStemHost(cell, policy)) {
          throw new Error(`refused HQ/ineligible host placement for ${cell.id} on ${cell.host} (${cell.hostClass})`);
        }
        if (held.has(cell.id)) throw new Error(`stem cell ${cell.id} is not reusable`);
        held.add(cell.id);
        try {
          return await opts.runCell(cell, env, ctx);
        } finally {
          // Cleanup is part of the attempt: fleet completion must not expose a dirty body.
          // An absent reset handler is unknown cleanliness, never permission to reuse.
          const outcome = await resetCell(cell, policy, opts.resetStep ?? (() => {
            throw new Error('Body reset handler is unavailable');
          }), opts.onLedger);
          (env as PoolEnvelope & { [resetOwner]?: ResetOutcome[] })[resetOwner]?.push(outcome);
          if (outcome.outcome === 'reused') held.delete(cell.id);
        }
      },
    },
  });

  const checkHqPlacement = (cells: readonly StemCell[], env: PoolEnvelope) => {
    const refused: Array<{ cellId: string; host: string; hostClass: string; why: string }> = [];
    for (const c of cells) {
      if (isEligibleStemHost(c, policy)) continue;
      const body = cellToBodyFact(c, { policy, universe });
      const skips: string[] = [];
      const p = placeTask({
        env,
        bodies: [body],
        loads: new Map(),
        avoid: new Set(),
        payerLive: 0,
        gate: null,
        policy: fleetPolicy,
        skip: (_b, reason) => skips.push(reason),
      });
      const why = skips[0] ?? (p.kind === 'wait' ? p.reason : `refuse_hosts ${policy.refuseHosts.join(',')}`);
      refused.push({ cellId: c.id, host: c.host, hostClass: c.hostClass, why });
      opts.onLedger?.({ event: 'elan.stem.hq-refused', cell: c.id, host: c.host, hostClass: c.hostClass, why });
    }
    return refused;
  };

  async function leaseCells(req: StemLeaseRequest): Promise<StemLeaseResult> {
    const nowMs = now();
    const cells = opts.getCells().filter((c) => !held.has(c.id));
    const resets: ResetOutcome[] = [];
    const signals = req.signals ?? { needs_merge: req.jobs.length };
    const plan = planHematopoiesis({
      policy,
      signals,
      cells,
      jobs: req.jobs,
      history: req.history ?? [],
      nowMs,
      lastDemandMs: req.lastDemandMs === undefined ? nowMs : req.lastDemandMs,
      ...(req.placeClass ? { placeClass: req.placeClass } : {}),
    });

    const probeEnv: PoolEnvelope = {
      taskId: `probe-${nowMs}`,
      description: 'stem placement check',
      prompt: 'probe',
      payer: req.payer ?? null,
      universe,
      shape: 'artifact',
      avoidHosts: cells.filter((c) => !isEligibleStemHost(c, policy)).map((c) => c.host),
    };
    const refusedHq = checkHqPlacement(cells, probeEnv);
    const noteStart = notifications.length;
    const eventStart = events.length;
    const launched: LaunchAnswer[] = [];
    const cellMap = cellById();

    for (const diff of plan.differentiate) {
      const cell = cellMap.get(diff.cellId);
      if (!cell || !isEligibleStemHost(cell, policy)) continue;
      const env: PoolEnvelope & { [resetOwner]: ResetOutcome[] } = {
        [resetOwner]: resets,
        taskId: `${diff.recipe}:${diff.input}:${diff.cellId}`,
        description: `${diff.recipe} on ${diff.cellId}`,
        prompt: diff.input,
        payer: req.payer ?? null,
        universe,
        shape: bodyKindForCell(cell) === 'pod' ? 'heavy' : 'artifact',
        argv: [diff.recipe, diff.input],
        avoidHosts: cells.filter((c) => c.id !== cell.id).map((c) => c.host),
      };
      const ans = pool.launch(env);
      launched.push(ans);
      opts.onLedger?.({
        event: 'elan.stem.fleet-lease',
        cell: cell.id,
        host: cell.host,
        hostClass: cell.hostClass,
        recipe: diff.recipe,
        input: diff.input,
        accepted: ans.accepted,
        placement: ans.accepted ? ans.placement.kind : 'refused',
      });
    }

    await pool.idle();

    return {
      plan,
      refusedHq,
      launched,
      notifications: notifications.slice(noteStart),
      resets,
      events: events.slice(eventStart),
      snapshot: pool.snapshot(),
    };
  }

  return {
    pool,
    policy,
    fleetPolicy,
    leaseCells,
    store,
  };
}
