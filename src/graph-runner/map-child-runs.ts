/**
 * GRAPH-MAP-CHILD-RUNS (SMALL-FIXES 1c · GAP 행 9) — dynamic-N fan-out where every mapped item
 * executes as a separate, independent child run rather than an in-process nested unit call.
 *
 * Key properties:
 *  - Dynamic N: handles 0, 1, 5, 40+ items (not bounded by static 2..32 branch unrolling).
 *  - Separate runs: each item gets its own deterministic K5 launch key (`deriveMapChildLaunchKey`)
 *    and independent child run ID (`childRunId`) with a fresh call stack (no false parent cycle rejection).
 *  - Bounded concurrency: worker pool caps in-flight child runs to `maxParallel` while draining all N items.
 *  - Idempotent resume: already-completed child records matching `launchKey` are reused without relaunching.
 *  - Optional `where` filter and `partial: 'accept-with-gaps'` handling (fail-closed when all launched fail).
 *  - Optional `failFast` (GRAPH-MAP-GENERAL): after the first failed child no further item is launched; the
 *    unlaunched items are recorded as `cancelled`. With `maxParallel: 1` this is a strictly sequential, index-ordered
 *    walk that stops at the first failure (the workflow `iteration` semantics).
 */
import { createHash } from 'node:crypto';
import type { GraphNodeSpec } from '../self-implement/graph-yaml.js';
import { evaluateGraphV2MapWhere, validateGraphV2MapWhere, type GraphV2MapWhere } from '../graph-v2/map-where.js';

export interface GraphV2MapChildRunsSpec {
  readonly over: string;
  readonly as: string;
  readonly maxParallel?: number;
  readonly partial?: 'accept-with-gaps';
  readonly where?: GraphV2MapWhere;
  readonly call?: string;
  readonly callEntry?: string;
  /** Stop launching new items after the first failed child (in-flight children still settle). */
  readonly failFast?: boolean;
}

export interface MapChildRunRecord {
  readonly index: number;
  readonly launchKey: string;
  readonly childRunId: string;
  readonly parentRunId: string;
  readonly status: 'done' | 'failed' | 'filtered' | 'cancelled';
  readonly outcome: string;
  readonly reused: boolean;
  readonly result?: unknown;
  readonly error?: string;
  readonly startedAt: string;
  readonly endedAt: string;
}

export interface MapChildRunsLaunchRequest {
  readonly index: number;
  readonly totalItems: number;
  readonly alias: string;
  readonly item: unknown;
  readonly launchKey: string;
  readonly parentRunId: string;
  readonly nodeId: string;
  readonly spec: GraphV2MapChildRunsSpec;
}

export interface MapChildRunsLaunchResponse {
  readonly childRunId: string;
  readonly ok: boolean;
  readonly outcome: string;
  readonly reused?: boolean;
  readonly result?: unknown;
  readonly error?: string;
}

export interface MapChildRunsResult {
  readonly ok: boolean;
  readonly outcome: string;
  readonly totalItems: number;
  readonly launchedCount: number;
  readonly filteredCount: number;
  readonly doneCount: number;
  readonly failedCount: number;
  readonly reusedCount: number;
  /** Items never launched because an earlier child failed under `failFast`. */
  readonly cancelledCount: number;
  readonly partialAccepted: boolean;
  readonly maxConcurrentObserved: number;
  readonly children: readonly MapChildRunRecord[];
  readonly items: readonly unknown[];
}

const defaultDynamicMaxParallel = 4; // 출처: GRAPH-MAP-CHILD-RUNS 동적 N 자식 런 기본 동시 실행 창

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
}

/**
 * WEAVE-SWARM-MAP — which child run serves an item when the map node is entered again (a retry edge back to it · a resume):
 * a child that ended well is reused as is; a child that failed is NOT reused — the item gets the next attempt id
 * (`<base>-retry<n>`), so only the failed shards run again and every earlier attempt stays on disk as evidence.
 */
export function pickMapChildAttempt<T extends { readonly status: string; readonly path: readonly string[] }>(
  baseRunId: string,
  read: (runId: string) => T | undefined,
): { readonly childRunId: string; readonly existing?: T; readonly attempt: number } {
  for (let attempt = 1; ; attempt += 1) {
    const childRunId = attempt === 1 ? baseRunId : `${baseRunId}-retry${attempt}`;
    const prior = read(childRunId);
    if (!prior) return { childRunId, attempt };
    const failed = prior.status === 'failed' || (prior.status === 'done' && prior.path.at(-1) === 'failed');
    if (!failed) return { childRunId, existing: prior, attempt };
  }
}

/** Extract lowered dynamic-N child-run map metadata from `node.input`, if present. */
export function parseMapChildRunsSpec(nodeInput: unknown): GraphV2MapChildRunsSpec | undefined {
  const rec = asRecord(nodeInput);
  const raw = asRecord(rec?.__graphV2MapChildRuns);
  if (!raw) return undefined;
  if (typeof raw.over !== 'string' || !raw.over.trim()) throw new Error('invalid lowered map-child-runs over');
  if (typeof raw.as !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw.as)) {
    throw new Error('invalid lowered map-child-runs alias');
  }
  const maxParallel = raw.maxParallel;
  if (maxParallel !== undefined && (!Number.isSafeInteger(maxParallel) || (maxParallel as number) < 1)) {
    throw new Error('invalid lowered map-child-runs maxParallel');
  }
  const partial = raw.partial;
  if (partial !== undefined && partial !== 'accept-with-gaps') {
    throw new Error('invalid lowered map-child-runs partial policy');
  }
  const failFast = raw.failFast;
  if (failFast !== undefined && typeof failFast !== 'boolean') throw new Error('invalid lowered map-child-runs failFast');
  const where = raw.where === undefined ? undefined : validateGraphV2MapWhere(raw.where, raw.as);
  if (raw.where !== undefined && !where) throw new Error('invalid lowered map-child-runs where');
  return {
    over: raw.over,
    as: raw.as,
    ...(maxParallel === undefined ? {} : { maxParallel: maxParallel as number }),
    ...(partial === undefined ? {} : { partial }),
    ...(where === undefined ? {} : { where }),
    ...(typeof raw.call === 'string' ? { call: raw.call } : {}),
    ...(typeof raw.callEntry === 'string' ? { callEntry: raw.callEntry } : {}),
    ...(failFast === true ? { failFast } : {}),
  };
}

/** True when a subgraph node launches separate child runs (`fan_out` or lowered `__graphV2MapChildRuns`) instead of a nested unit call. */
export function isSeparateChildRunFanOutNode(node: Pick<GraphNodeSpec, 'fanOut' | 'input'>): boolean {
  if (typeof node.fanOut === 'string' && node.fanOut.trim().length > 0) return true;
  const rec = asRecord(node.input);
  return !!asRecord(rec?.__graphV2MapChildRuns);
}

/** Deterministic K5 launch key for one mapped child run (idempotent across retries & restarts). */
export function deriveMapChildLaunchKey(
  parentRunId: string,
  nodeId: string,
  index: number,
  item: unknown,
): string {
  const digest = createHash('sha256')
    .update(`${parentRunId}\0${nodeId}\0${index}\0${stableJson(item)}`)
    .digest('hex');
  return `map-child:${parentRunId}:${nodeId}:${index}:${digest.slice(0, 16)}`; // 출처: K5 launch-key 16-hex prefix
}

function readNestedPath(root: unknown, segments: readonly string[]): unknown {
  let cursor = root;
  for (const seg of segments) {
    if (seg === '__proto__' || seg === 'prototype' || seg === 'constructor') return undefined;
    const obj = asRecord(cursor);
    if (!obj || !Object.hasOwn(obj, seg)) return undefined;
    cursor = obj[seg];
  }
  return cursor;
}

function parseMaybeJsonObject(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  try {
    return JSON.parse(trimmed);
  } catch {
    const lines = trimmed.split('\n').reverse();
    for (const line of lines) {
      const candidate = line.trim();
      if (!candidate.startsWith('{')) continue;
      try {
        return JSON.parse(candidate);
      } catch {
        /* continue */
      }
    }
    return raw;
  }
}

/** Resolve dynamic-N items from `$input`, `$input.<path>`, or `$<priorNode>.result(.<path>)?`. */
export function resolveMapChildItems(
  over: string,
  outputs: Readonly<Record<string, unknown>>,
  graphInput?: unknown,
): readonly unknown[] {
  if (over === '$input') {
    if (!Array.isArray(graphInput)) throw new Error('map-child-runs source $input is not an array');
    return graphInput;
  }
  if (over.startsWith('$input.')) {
    const resolved = readNestedPath(graphInput, over.slice('$input.'.length).split('.'));
    if (!Array.isArray(resolved)) throw new Error(`map-child-runs source is not an array: ${over}`);
    return resolved;
  }
  const match = /^\$([A-Za-z0-9][A-Za-z0-9._-]*)\.result(?:\.([A-Za-z0-9._-]+))?$/.exec(over);
  if (!match) throw new Error(`invalid map-child-runs over reference: ${over}`);
  const sourceNode = match[1]!;
  const tailPath = match[2];
  const rawOutput = parseMaybeJsonObject(outputs[sourceNode]);
  const base = asRecord(rawOutput)?.result;
  const resolved = tailPath ? readNestedPath(base, tailPath.split('.')) : base;
  if (!Array.isArray(resolved)) {
    throw new Error(`map-child-runs source has no array at ${over}`);
  }
  return resolved;
}

function aggregateMapOutcome(
  launched: readonly MapChildRunRecord[],
  ok: boolean,
  isUnitCall: boolean,
): string {
  if (launched.length === 0) return isUnitCall ? 'done' : 'ok';
  const unitExits = new Set(['done', 'rework', 'needs-human', 'failed']);
  const outcomes = launched.map((c) => c.outcome);
  if (isUnitCall || outcomes.every((o) => unitExits.has(o))) {
    if (ok) {
      if (outcomes.includes('rework')) return 'rework';
      if (outcomes.includes('needs-human')) return 'needs-human';
      return 'done';
    }
    for (const worst of ['failed', 'needs-human', 'rework', 'done']) {
      if (outcomes.includes(worst)) return worst;
    }
    return 'failed';
  }
  return ok ? 'ok' : 'fail';
}

/**
 * Execute a dynamic-N map fan-out as separate child runs with bounded concurrency (`maxParallel`),
 * deterministic K5 launch keys, optional `where` filtering, crash-resume idempotency, and partial-gap policy.
 */
export async function executeMapChildRuns(input: {
  readonly spec: GraphV2MapChildRunsSpec;
  readonly parentRunId: string;
  readonly nodeId: string;
  readonly outputs: Readonly<Record<string, unknown>>;
  readonly graphInput?: unknown;
  readonly priorChildren?: readonly MapChildRunRecord[];
  readonly signal?: AbortSignal;
  readonly now?: () => Date;
  readonly launchChild: (req: MapChildRunsLaunchRequest) => Promise<MapChildRunsLaunchResponse>;
}): Promise<MapChildRunsResult> {
  const { spec, parentRunId, nodeId, outputs, graphInput, signal, launchChild } = input;
  const clock = input.now ?? (() => new Date());
  const rawItems = resolveMapChildItems(spec.over, outputs, graphInput);
  const totalItems = rawItems.length;
  const maxParallel = spec.maxParallel ?? defaultDynamicMaxParallel;

  const priorByKey = new Map<string, MapChildRunRecord>();
  for (const prev of input.priorChildren ?? []) {
    if (prev.status === 'done') priorByKey.set(prev.launchKey, prev);
  }

  const records = new Array<MapChildRunRecord>(totalItems);
  const workQueue: Array<{ readonly index: number; readonly item: unknown; readonly launchKey: string }> = [];

  for (let index = 0; index < totalItems; index += 1) {
    const item = rawItems[index];
    const launchKey = deriveMapChildLaunchKey(parentRunId, nodeId, index, item);
    if (spec.where && !evaluateGraphV2MapWhere(spec.where, { alias: spec.as, item, index, graphInput, outputs })) {
      const ts = clock().toISOString();
      records[index] = {
        index,
        launchKey,
        childRunId: `filtered:${index}`,
        parentRunId,
        status: 'filtered',
        outcome: 'filtered',
        reused: false,
        startedAt: ts,
        endedAt: ts,
      };
      continue;
    }
    const existing = priorByKey.get(launchKey);
    if (existing) {
      records[index] = { ...existing, reused: true };
      continue;
    }
    workQueue.push({ index, item, launchKey });
  }

  let cursor = 0;
  let inFlight = 0;
  let maxConcurrentObserved = 0;
  let stopLaunching = false;

  const worker = async (): Promise<void> => {
    while (cursor < workQueue.length && !stopLaunching) {
      if (signal?.aborted) throw new Error(`map-child-runs aborted: ${nodeId}`);
      const job = workQueue[cursor]!;
      cursor += 1;
      inFlight += 1;
      if (inFlight > maxConcurrentObserved) maxConcurrentObserved = inFlight;
      const startedAt = clock().toISOString();
      try {
        const res = await launchChild({
          index: job.index,
          totalItems,
          alias: spec.as,
          item: structuredClone(job.item),
          launchKey: job.launchKey,
          parentRunId,
          nodeId,
          spec,
        });
        records[job.index] = {
          index: job.index,
          launchKey: job.launchKey,
          childRunId: res.childRunId,
          parentRunId,
          status: res.ok ? 'done' : 'failed',
          outcome: res.outcome,
          reused: res.reused === true,
          ...(res.result === undefined ? {} : { result: res.result }),
          ...(res.error === undefined ? {} : { error: res.error }),
          startedAt,
          endedAt: clock().toISOString(),
        };
        if (!res.ok && spec.failFast) stopLaunching = true;
      } catch (cause) {
        records[job.index] = {
          index: job.index,
          launchKey: job.launchKey,
          childRunId: `failed:${job.index}`,
          parentRunId,
          status: 'failed',
          outcome: 'failed',
          reused: false,
          error: cause instanceof Error ? cause.message : String(cause),
          startedAt,
          endedAt: clock().toISOString(),
        };
        if (spec.failFast) stopLaunching = true;
      } finally {
        inFlight -= 1;
      }
    }
  };

  const workerCount = Math.min(maxParallel, workQueue.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  // failFast: every queued item a worker never picked up is recorded, so `children` stays index-dense.
  for (const job of workQueue.slice(cursor)) {
    const ts = clock().toISOString();
    records[job.index] = {
      index: job.index,
      launchKey: job.launchKey,
      childRunId: `cancelled:${job.index}`,
      parentRunId,
      status: 'cancelled',
      outcome: 'cancelled',
      reused: false,
      startedAt: ts,
      endedAt: ts,
    };
  }

  const launched = records.filter((r) => r.status !== 'filtered' && r.status !== 'cancelled');
  const cancelledCount = records.filter((r) => r.status === 'cancelled').length;
  const filteredCount = records.filter((r) => r.status === 'filtered').length;
  const doneChildren = launched.filter((r) => r.status === 'done');
  const failedChildren = launched.filter((r) => r.status === 'failed');
  const reusedCount = launched.filter((r) => r.reused).length;
  const partialAccepted =
    spec.partial === 'accept-with-gaps' &&
    failedChildren.length > 0 &&
    (doneChildren.length > 0 || launched.length === 0);
  const ok = failedChildren.length === 0 || partialAccepted;
  const outcome = aggregateMapOutcome(launched, ok, Boolean(spec.call));
  const items = doneChildren.map((r) => r.result);

  return {
    ok,
    outcome,
    totalItems,
    launchedCount: launched.length,
    filteredCount,
    doneCount: doneChildren.length,
    failedCount: failedChildren.length,
    reusedCount,
    cancelledCount,
    partialAccepted,
    maxConcurrentObserved,
    children: records,
    items,
  };
}
