// OBJECT-CACHE-BUS-INVALIDATED (0.4.7 P1 · OP/claude):
// Shared bus-invalidated object cache for expensive reads (board · PR list · fed snapshot · KPI · resource ledger).
// Key = `${kind}:${id}`; bus write events invalidate exact mapped objects via graphs/policies/object-cache-invalidation.yaml,
// single-flight coalescing collapses concurrent readers to 1 upstream load, and TTL acts strictly as an auxiliary safety bound.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type CacheObjectKind =
  | 'board'
  | 'cell'
  | 'pr-list'
  | 'pr'
  | 'fed-snapshot'
  | 'kpi'
  | 'resource-ledger';

export interface CacheInvalidationTarget {
  readonly kind: CacheObjectKind;
  readonly id: string;
}

export interface ObjectCachePolicy {
  readonly version: number;
  readonly defaultTtlMs: number;
  readonly objectKinds: readonly CacheObjectKind[];
  readonly invalidationRules: Readonly<Record<string, readonly CacheInvalidationTarget[]>>;
}

export interface ObjectCacheBusEvent {
  readonly kind: string;
  readonly objectId?: string;
  readonly scopeId?: string;
}

export interface ObjectCacheKpi {
  readonly totalReads: number;
  readonly hits: number;
  readonly coalesced: number;
  readonly misses: number;
  readonly sourceLoads: number;
  readonly sourceLoadErrors?: number;
  readonly invalidations: number;
  readonly hitRate: number;
  readonly size: number;
}

interface CacheEntry<T = unknown> {
  readonly key: string;
  readonly value: T;
  readonly storedAt: number;
  readonly expiresAt: number;
}

interface InFlightLoad<T = unknown> {
  readonly generation: number;
  readonly promise: Promise<T>;
}

export function defaultObjectCachePolicyPath(repoRoot: string): string {
  return join(resolve(repoRoot), 'graphs', 'policies', 'object-cache-invalidation.yaml');
}

export function loadObjectCachePolicy(policyPath: string): ObjectCachePolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown>;
  const defaultTtlMs = Number(raw.default_ttl_ms);
  if (!Number.isFinite(defaultTtlMs) || defaultTtlMs <= 0) {
    throw new Error('object-cache policy default_ttl_ms must be > 0');
  }
  const objectKinds = raw.object_kinds;
  if (!Array.isArray(objectKinds) || !objectKinds.every((k) => typeof k === 'string')) {
    throw new Error('object-cache policy missing object_kinds list');
  }
  const rulesRaw = raw.invalidation_rules;
  if (!rulesRaw || typeof rulesRaw !== 'object' || Array.isArray(rulesRaw)) {
    throw new Error('object-cache policy missing invalidation_rules map');
  }
  const invalidationRules: Record<string, readonly CacheInvalidationTarget[]> = {};
  for (const [eventKind, targets] of Object.entries(rulesRaw as Record<string, unknown>)) {
    if (!Array.isArray(targets)) continue;
    invalidationRules[eventKind] = targets
      .filter((t): t is { kind: string; id: string } => Boolean(t && typeof t === 'object' && typeof (t as { kind?: unknown }).kind === 'string' && typeof (t as { id?: unknown }).id === 'string'))
      .map((t) => ({ kind: t.kind as CacheObjectKind, id: t.id }));
  }
  return {
    version: Number(raw.version ?? 1),
    defaultTtlMs,
    objectKinds: objectKinds as CacheObjectKind[],
    invalidationRules,
  };
}

export function objectCacheKey(kind: CacheObjectKind, id: string): string {
  const cleanId = id.trim();
  if (!cleanId) throw new Error(`cache object id is required for kind=${kind}`);
  return `${kind}:${cleanId}`;
}

export function createBusInvalidatedObjectCache(deps: {
  readonly policy: ObjectCachePolicy;
  readonly now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const store = new Map<string, CacheEntry>();
  const inFlight = new Map<string, InFlightLoad>();
  const generations = new Map<string, number>();

  let totalReads = 0;
  let hits = 0;
  let coalesced = 0;
  let misses = 0;
  let sourceLoads = 0;
  let sourceLoadErrors = 0;
  let invalidations = 0;

  const bumpGeneration = (key: string): number => {
    const next = (generations.get(key) ?? 0) + 1;
    generations.set(key, next);
    return next;
  };

  const invalidateKey = (key: string): boolean => {
    bumpGeneration(key);
    inFlight.delete(key);
    const existed = store.delete(key);
    if (existed) invalidations += 1;
    return existed;
  };

  const invalidateByPrefix = (prefix: string): number => {
    let count = 0;
    for (const key of [...store.keys()]) {
      if (key.startsWith(prefix)) {
        if (invalidateKey(key)) count += 1;
      }
    }
    for (const key of [...inFlight.keys()]) {
      if (key.startsWith(prefix)) {
        bumpGeneration(key);
        inFlight.delete(key);
      }
    }
    return count;
  };

  const getOrLoad = async <T>(
    kind: CacheObjectKind,
    id: string,
    loader: () => Promise<T>,
    options: { readonly ttlMs?: number } = {},
  ): Promise<T> => {
    const key = objectCacheKey(kind, id);
    const currentMs = now();
    totalReads += 1;

    const cached = store.get(key);
    if (cached && currentMs < cached.expiresAt) {
      hits += 1;
      return cached.value as T;
    }
    if (cached && currentMs >= cached.expiresAt) {
      store.delete(key);
    }

    const active = inFlight.get(key);
    if (active) {
      coalesced += 1;
      return active.promise as Promise<T>;
    }

    misses += 1;
    sourceLoads += 1;
    const gen = generations.get(key) ?? 0;
    const ttlMs = options.ttlMs !== undefined && Number.isFinite(options.ttlMs) && options.ttlMs > 0
      ? options.ttlMs
      : deps.policy.defaultTtlMs;

    const promise = (async () => {
      try {
        const value = await loader();
        // Guard against mid-flight invalidation: only populate cache if generation has not moved.
        if ((generations.get(key) ?? 0) === gen) {
          const ts = now();
          store.set(key, { key, value, storedAt: ts, expiresAt: ts + ttlMs });
        }
        return value;
      } catch (error) {
        sourceLoadErrors += 1;
        throw error;
      } finally {
        const cur = inFlight.get(key);
        if (cur && cur.generation === gen) inFlight.delete(key);
      }
    })();

    inFlight.set(key, { generation: gen, promise });
    return promise;
  };

  const onBusEvent = (event: ObjectCacheBusEvent): readonly string[] => {
    const targets = deps.policy.invalidationRules[event.kind];
    if (!targets || targets.length === 0) return [];
    const removed: string[] = [];
    for (const target of targets) {
      const resolvedId = target.id === '$objectId'
        ? event.objectId?.trim()
        : target.id === '$scopeId'
          ? event.scopeId?.trim()
          : target.id;
      if (!resolvedId) continue;
      if (resolvedId === '*') {
        const count = invalidateByPrefix(`${target.kind}:`);
        if (count > 0) removed.push(`${target.kind}:*`);
        continue;
      }
      const key = objectCacheKey(target.kind, resolvedId);
      if (invalidateKey(key)) removed.push(key);
    }
    return removed;
  };

  const peek = <T>(kind: CacheObjectKind, id: string): T | undefined => {
    const key = objectCacheKey(kind, id);
    const entry = store.get(key);
    if (!entry) return undefined;
    if (now() >= entry.expiresAt) {
      store.delete(key);
      return undefined;
    }
    return entry.value as T;
  };

  /** Reset in-memory cache (models daemon restart without leaking pre-restart entries). */
  const reset = (): void => {
    for (const key of [...store.keys()]) bumpGeneration(key);
    for (const key of [...inFlight.keys()]) bumpGeneration(key);
    store.clear();
    inFlight.clear();
  };

  const kpi = (): ObjectCacheKpi => ({
    totalReads,
    hits,
    coalesced,
    misses,
    sourceLoads,
    sourceLoadErrors,
    invalidations,
    hitRate: totalReads > 0 ? (hits + coalesced) / totalReads : 0,
    size: store.size,
  });

  return { getOrLoad, onBusEvent, invalidateKey, reset, peek, kpi };
}
