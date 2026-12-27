// MAP-REDUCE@1 core (SUBAGENT-SCALE-OUT · 대표 12-04 01:55 «map reduce 를 돌릴 수 있는 구조를 만들어야 지금의 사슬을 더 빨리 끊고
// 개선할 수 있습니다»).
//
// S: one session could fan subagents out (src/worker/subagent-scale-out.ts) but every caller that wanted «split the work, run the
//    parts in parallel, put it back together» (the tsc radius check · chain-cutting refactors) had to write its own loop.
// C: no shared structure for shards — no lease per shard, no idempotent fan-in, no retry of a failed shard on another host, no
//    cancel, no partial-failure rule, no progress the Work canvas can read.
// Q: one reusable unit any caller can hand «input + shard policy + what to run per shard» and get back one decided answer?
// A: split (policy strategy: items · groups · given) → fan-out through the scale-out scheduler (local slots → worker host child
//    harness → Pod, body-agnostic) → per shard an agent child (prompt) or a command child (argv) → fan-in (first ok result per
//    shard wins · a failed shard re-runs ≤ retry.per_shard times, never on the host it failed on) → reduce (concat · aggregate@1 ·
//    none) → decision (pass · refuse · fallback · cancelled) from graphs/policies/map-reduce.yaml. graphs/units/map-reduce.yaml
//    is the graph face (handlers in src/graph-runner/map-reduce-handlers.ts); `runMapReduce` is the TS door for code callers.
// 세 얼굴: 관측 = onProgress (total · done · failed · running · queued · retried) ⊕ the result rows (shard · ok · ranOn · attempts) ·
//          판단 근거 = map-reduce.yaml ⊕ subagent-scale-out.yaml ⊕ the hosts the port offers ·
//          수복과 인계 = shard retry on another host · cancel releases every lease · the fallback exit hands the failed shards back.
import type { UniverseCapture } from './remote-universe.js';
import policyDoc from '../../graphs/policies/map-reduce.yaml';
import { aggregateParts } from '../kit/elan-organ/aggregate.js';
import {
  createSubagentScaleOut, loadSubagentScaleOutPolicy, type ChildResult, type OverflowHost, type OverflowTarget,
  type SubagentEnvelope, type SubagentScaleOutPolicy,
} from './subagent-scale-out.js';

// ---------- policy ----------

export type SplitStrategy = 'items' | 'groups' | 'given';
export type ReduceStrategy = 'concat' | 'aggregate' | 'none';

export interface MapReducePolicy {
  readonly split: { readonly defaultStrategy: SplitStrategy; readonly shardSize: number; readonly maxShards: number };
  readonly retry: { readonly perShard: number; readonly avoidFailedHost: boolean };
  readonly decision: { readonly passAtLeast: number; readonly refuseBelow: number };
  readonly reduce: { readonly default: ReduceStrategy };
  readonly progress: { readonly everyShards: number };
}

const SPLITS: readonly SplitStrategy[] = ['items', 'groups', 'given'];
const REDUCES: readonly ReduceStrategy[] = ['concat', 'aggregate', 'none'];

export function parseMapReducePolicy(raw: unknown): MapReducePolicy {
  const errors: string[] = [];
  const doc = (raw ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const g = (sect: string, key: string): unknown => doc[sect]?.[key];
  const int = (sect: string, key: string, min: number): number => {
    const v = g(sect, key);
    if (typeof v === 'number' && Number.isInteger(v) && v >= min) return v;
    errors.push(`${sect}.${key}: an integer ≥ ${min} is required`);
    return min;
  };
  const ratio = (sect: string, key: string): number => {
    const v = g(sect, key);
    if (typeof v === 'number' && v >= 0 && v <= 1) return v;
    errors.push(`${sect}.${key}: a ratio 0..1 is required`);
    return 0;
  };
  const oneOf = <T extends string>(sect: string, key: string, list: readonly T[]): T => {
    const v = g(sect, key);
    if (typeof v === 'string' && (list as readonly string[]).includes(v)) return v as T;
    errors.push(`${sect}.${key}: one of ${list.join(' | ')} is required`);
    return list[0]!;
  };
  const avoid = g('retry', 'avoid_failed_host');
  if (typeof avoid !== 'boolean') errors.push('retry.avoid_failed_host: true or false is required');
  const p: MapReducePolicy = {
    split: { defaultStrategy: oneOf('split', 'default_strategy', SPLITS), shardSize: int('split', 'shard_size', 1), maxShards: int('split', 'max_shards', 1) },
    retry: { perShard: int('retry', 'per_shard', 0), avoidFailedHost: avoid === true },
    decision: { passAtLeast: ratio('decision', 'pass_at_least'), refuseBelow: ratio('decision', 'refuse_below') },
    reduce: { default: oneOf('reduce', 'default', REDUCES) },
    progress: { everyShards: int('progress', 'every_shards', 1) },
  };
  if (errors.length === 0 && p.decision.refuseBelow > p.decision.passAtLeast) errors.push('decision.refuse_below: must not exceed decision.pass_at_least');
  if (errors.length > 0) throw new Error(`graphs/policies/map-reduce.yaml: ${errors.join('; ')}`);
  return p;
}

let cached: MapReducePolicy | null = null;
export function loadMapReducePolicy(): MapReducePolicy { cached ??= parseMapReducePolicy(policyDoc); return cached; }

// ---------- split ----------

export interface Shard { readonly id: string; readonly payload: unknown }

/** Pure: input → shards. `items` chunks input.items (shard_size each, at most max_shards — chunks grow past that) · `groups`
 *  takes input.groups one shard each · `given` takes input.shards ({id, payload}) as an upstream node produced them. */
export function splitShards(input: { readonly strategy?: string; readonly items?: unknown; readonly groups?: unknown; readonly shards?: unknown }, policy: MapReducePolicy): { shards: Shard[] } | { error: string } {
  const strategy = (input.strategy ?? policy.split.defaultStrategy) as SplitStrategy;
  if (!SPLITS.includes(strategy)) return { error: `split strategy ${String(input.strategy)} is not one of ${SPLITS.join(' | ')}` };
  if (strategy === 'given') {
    if (!Array.isArray(input.shards) || input.shards.length === 0) return { error: 'split given: input.shards must be a non-empty list of {id, payload}' };
    const shards = input.shards.map((s, i) => {
      const o = (s ?? {}) as Record<string, unknown>;
      return { id: typeof o.id === 'string' && o.id ? o.id : `s${i + 1}`, payload: 'payload' in o ? o.payload : s };
    });
    if (new Set(shards.map((s) => s.id)).size !== shards.length) return { error: 'split given: shard ids must be unique' };
    if (shards.length > policy.split.maxShards) return { error: `split given: ${shards.length} shards > max_shards ${policy.split.maxShards}` };
    return { shards };
  }
  const list = strategy === 'groups' ? input.groups : input.items;
  if (!Array.isArray(list) || list.length === 0) return { error: `split ${strategy}: input.${strategy} must be a non-empty list` };
  if (strategy === 'groups') {
    if (list.length > policy.split.maxShards) return { error: `split groups: ${list.length} groups > max_shards ${policy.split.maxShards}` };
    return { shards: list.map((g, i) => ({ id: `s${i + 1}`, payload: g })) };
  }
  const size = Math.max(policy.split.shardSize, Math.ceil(list.length / policy.split.maxShards));
  const shards: Shard[] = [];
  for (let i = 0; i < list.length; i += size) {
    const chunk = list.slice(i, i + size);
    shards.push({ id: `s${shards.length + 1}`, payload: size === 1 ? chunk[0] : chunk });
  }
  return { shards };
}

// ---------- the map (fan-out ⊕ fan-in) ----------

/** What runs per shard: an agent child (prompt, `{shard}` = the payload) or a command child (argv, `{shard}` = the payload). */
export type ShardRun =
  | { readonly kind: 'agent'; readonly prompt: string; readonly subagentType?: string; readonly budgetMinutes?: number }
  | { readonly kind: 'command'; readonly argv: readonly string[] };

export interface MapReducePorts {
  /** Capture the parent once, when this map first dispatches remotely. */
  readonly parentUniverse?: () => Promise<UniverseCapture>;
  readonly reserveRemote?: (host: string) => void;
  readonly runLocal: (env: SubagentEnvelope, signal?: AbortSignal) => Promise<ChildResult>;
  readonly runRemote: (env: SubagentEnvelope, host: string, target: OverflowTarget, signal?: AbortSignal, capture?: UniverseCapture) => Promise<ChildResult>;
  readonly hosts: () => readonly OverflowHost[];
  readonly localCeiling: number;
  readonly now?: () => number;
}

export interface MapReduceProgress {
  readonly total: number;
  readonly done: number;
  readonly failed: number;
  readonly running: number;
  readonly queued: number;
  readonly retried: number;
}

export interface ShardRow {
  readonly shard: string;
  readonly ok: boolean;
  readonly output: string;
  readonly ranOn: string;
  readonly attempts: number;
}

export interface MapResult {
  readonly rows: readonly ShardRow[];
  readonly ok: number;
  readonly failed: number;
  readonly cancelled: boolean;
  readonly retried: number;
  readonly duplicatesDropped: number;
  readonly byHost: Readonly<Record<string, number>>;
  readonly peakConcurrent: number;
  /** Shard leases still held when the map returned — always 0 (a non-zero value is a defect the sim pins). */
  readonly leasesLeft: number;
}

const payloadText = (p: unknown): string => (typeof p === 'string' ? p : JSON.stringify(p));

export function shardEnvelope(shard: Shard, run: ShardRun, attempt: number, avoidHosts: readonly string[], description: string): SubagentEnvelope {
  const base = { taskId: `${shard.id}#${attempt}`, description: `${description} · ${shard.id}`, depth: 0, ...(avoidHosts.length ? { avoidHosts } : {}) };
  if (run.kind === 'command') {
    return { ...base, prompt: '', subagentType: 'command', argv: run.argv.map((a) => a.split('{shard}').join(payloadText(shard.payload))) };
  }
  return {
    ...base,
    prompt: run.prompt.includes('{shard}') ? run.prompt.split('{shard}').join(payloadText(shard.payload)) : `${run.prompt}\n\n${payloadText(shard.payload)}`,
    subagentType: run.subagentType ?? 'general-purpose',
    ...(run.budgetMinutes !== undefined ? { budgetMinutes: run.budgetMinutes } : {}),
  };
}

/** Fan the shards out and in. Resolves once every shard has its answer (ok · failed after retries · cancelled). */
export async function runMapReduceMap(input: {
  readonly shards: readonly Shard[];
  readonly run: ShardRun;
  readonly ports: MapReducePorts;
  readonly policy?: MapReducePolicy;
  readonly scalePolicy?: SubagentScaleOutPolicy;
  readonly signal?: AbortSignal;
  readonly onProgress?: (p: MapReduceProgress) => void;
  readonly description?: string;
  /** Handed once, right after the scheduler opens: a late/out-of-band result for a shard attempt (`<shard>#<n>`) and cancel. */
  readonly control?: (c: { acceptResult(taskId: string, ranOn: string, result: ChildResult): boolean; cancel(reason: string): void }) => void;
}): Promise<MapResult> {
  const policy = input.policy ?? loadMapReducePolicy();
  const byId = new Map(input.shards.map((s) => [s.id, s]));
  const attempts = new Map<string, number>();
  const failedOn = new Map<string, string[]>();
  const rows = new Map<string, ShardRow>();
  const leases = new Map<string, string>(); // shard id → live task id (one lease per shard)
  let retried = 0;
  let settled = 0;
  let lateCopies = 0;
  let cancelled = false;
  const description = input.description ?? 'map-reduce';
  const captureParent = input.ports.parentUniverse;
  let parent: Promise<UniverseCapture> | undefined;
  // Keep the scheduler's slot reserved while the first capture is in flight.
  const capturing = new Map<string, number>();

  const so = createSubagentScaleOut({
    policy: input.scalePolicy ?? loadSubagentScaleOutPolicy(),
    localCeiling: input.ports.localCeiling,
    ports: {
      runLocal: input.ports.runLocal,
      runRemote: async (env, host, target, signal) => {
        input.ports.reserveRemote?.(host);
        if (!captureParent) return input.ports.runRemote(env, host, target, signal);
        const held = capturing.get(host) ?? 0;
        capturing.set(host, held + 1);
        let capture: UniverseCapture;
        try {
          capture = await (parent ??= captureParent());
        } finally {
          const left = capturing.get(host)! - 1;
          if (left) capturing.set(host, left);
          else capturing.delete(host);
        }
        if (signal?.aborted) throw signal.reason;
        return input.ports.runRemote({ ...env, universe: capture.stamp }, host, target, signal, capture);
      },
      hosts: () => input.ports.hosts().map((host) => ({
        ...host, freeSlots: Math.max(0, host.freeSlots - (capturing.get(host.name) ?? 0)),
      })),
      now: input.ports.now ?? Date.now,
      deliver: (n) => {
        const shardId = n.taskId.slice(0, n.taskId.lastIndexOf('#'));
        if (leases.get(shardId) === n.taskId) leases.delete(shardId);
        if (rows.get(shardId)?.ok) { lateCopies++; return; } // idempotent: the first ok result per shard wins
        const n0 = attempts.get(shardId) ?? 1;
        if (!n.ok && !cancelled && n0 <= policy.retry.perShard) {
          const avoid = [...(failedOn.get(shardId) ?? [])];
          if (policy.retry.avoidFailedHost && n.ranOn !== 'local' && n.ranOn !== 'none') avoid.push(n.ranOn);
          failedOn.set(shardId, avoid);
          attempts.set(shardId, n0 + 1);
          retried++;
          launch(byId.get(shardId)!, n0 + 1, avoid);
          return;
        }
        rows.set(shardId, { shard: shardId, ok: n.ok, output: n.output, ranOn: n.ranOn, attempts: n0 });
        settled++;
        if (input.onProgress && (settled % policy.progress.everyShards === 0 || settled === input.shards.length)) report();
      },
    },
  });
  const report = (): void => {
    const s = so.snapshot();
    const done = [...rows.values()].filter((r) => r.ok).length;
    input.onProgress?.({ total: input.shards.length, done, failed: rows.size - done, running: s.concurrent, queued: s.queued, retried });
  };
  function launch(shard: Shard, attempt: number, avoid: readonly string[]): void {
    const env = shardEnvelope(shard, input.run, attempt, avoid, description);
    leases.set(shard.id, env.taskId);
    const a = so.launch(env);
    if (!a.accepted) {
      leases.delete(shard.id);
      rows.set(shard.id, { shard: shard.id, ok: false, output: a.reason, ranOn: 'none', attempts: attempt });
      settled++;
    }
  }
  input.control?.({ acceptResult: (t, h, r) => so.acceptResult(t, h, r), cancel: (reason) => { cancelled = true; so.cancel(reason); } });
  const onAbort = (): void => { cancelled = true; so.cancel(String(input.signal?.reason ?? 'cancelled')); };
  if (input.signal?.aborted) onAbort();
  else input.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    for (const s of input.shards) { attempts.set(s.id, 1); if (!cancelled) launch(s, 1, []); else rows.set(s.id, { shard: s.id, ok: false, output: 'cancelled: before launch', ranOn: 'none', attempts: 0 }); }
    if (input.onProgress) report();
    await so.idle();
  } finally {
    input.signal?.removeEventListener('abort', onAbort);
  }
  const s = so.snapshot();
  const ordered = input.shards.map((sh) => rows.get(sh.id) ?? { shard: sh.id, ok: false, output: 'no answer', ranOn: 'none', attempts: attempts.get(sh.id) ?? 0 });
  const ok = ordered.filter((r) => r.ok).length;
  return {
    rows: ordered, ok, failed: ordered.length - ok, cancelled, retried, duplicatesDropped: s.duplicatesDropped + lateCopies,
    byHost: s.byHost, peakConcurrent: s.peakConcurrent, leasesLeft: leases.size + s.leases.length,
  };
}

// ---------- reduce ⊕ decision ----------

export function reduceRows(rows: readonly ShardRow[], strategy: ReduceStrategy, shards: readonly Shard[]): { strategy: ReduceStrategy; output: unknown } {
  if (strategy === 'none') return { strategy, output: null };
  if (strategy === 'concat') return { strategy, output: rows.filter((r) => r.ok).map((r) => r.output) };
  const parts = rows.map((r) => ({ part: r.shard, units: [r.shard], outcome: r.ok ? 'done' : 'failed', files: [], base: null, evidence: [r.output] }));
  const agg = aggregateParts(parts, shards.map((s) => s.id), { merge: ['evidence'], checks: [{ check: 'all-parts-done', onFail: 'needs-human' }, { check: 'units-covered', onFail: 'conflict' }] });
  return { strategy, output: agg };
}

export type MapReduceOutcome = 'pass' | 'refuse' | 'fallback' | 'cancelled';

export function decideMapReduce(map: Pick<MapResult, 'ok' | 'failed' | 'cancelled' | 'rows'>, policy: MapReducePolicy): { outcome: MapReduceOutcome; okRatio: number; reason: string; failedShards: string[] } {
  const total = map.ok + map.failed;
  const okRatio = total === 0 ? 0 : map.ok / total;
  const failedShards = map.rows.filter((r) => !r.ok).map((r) => r.shard);
  const pct = (x: number): string => `${Math.round(x * 100)}%`;
  if (map.cancelled) return { outcome: 'cancelled', okRatio, reason: `cancelled with ${map.ok}/${total} shards ok`, failedShards };
  if (okRatio >= policy.decision.passAtLeast) return { outcome: 'pass', okRatio, reason: `${map.ok}/${total} shards ok (≥ ${pct(policy.decision.passAtLeast)})`, failedShards };
  if (okRatio < policy.decision.refuseBelow) return { outcome: 'refuse', okRatio, reason: `${map.ok}/${total} shards ok (< ${pct(policy.decision.refuseBelow)})`, failedShards };
  return { outcome: 'fallback', okRatio, reason: `${map.ok}/${total} shards ok — failed: ${failedShards.join(', ')}`, failedShards };
}

/** The TS door: split → map → reduce → decide in one call (the tsc radius agent · chain-cutting refactors call this). */
export async function runMapReduce(input: {
  readonly split: { readonly strategy?: string; readonly items?: unknown; readonly groups?: unknown; readonly shards?: unknown };
  readonly run: ShardRun;
  readonly reduce?: ReduceStrategy;
  readonly ports: MapReducePorts;
  readonly policy?: MapReducePolicy;
  readonly scalePolicy?: SubagentScaleOutPolicy;
  readonly signal?: AbortSignal;
  readonly onProgress?: (p: MapReduceProgress) => void;
  readonly description?: string;
}) {
  const policy = input.policy ?? loadMapReducePolicy();
  const split = splitShards(input.split, policy);
  if ('error' in split) return { outcome: 'refuse' as const, reason: split.error, shards: [], map: null, reduce: null, okRatio: 0, failedShards: [] as string[] };
  const map = await runMapReduceMap({ ...input, shards: split.shards, policy });
  const reduce = reduceRows(map.rows, input.reduce ?? policy.reduce.default, split.shards);
  const d = decideMapReduce(map, policy);
  return { outcome: d.outcome, reason: d.reason, shards: split.shards, map, reduce, okRatio: d.okRatio, failedShards: d.failedShards };
}
