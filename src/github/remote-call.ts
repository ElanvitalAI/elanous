/** One measured execution at a GitHub boundary. Never put an URL, arguments, token, or body here. */
export interface GithubRemoteCall {
  kind: 'rest' | 'graphql' | 'gh-command' | 'git-clone' | 'git-fetch' | 'git-push';
  caller: string;
  route: string;
  method?: string;
  host: string;
  scopeId?: string;
  runId?: string;
  retry?: number;
}

export interface GithubRemoteOutcome<T> {
  failed: boolean;
  result?: T;
  error?: unknown;
}

export interface GithubRemoteCallOptions<T> {
  /** Return an observed HTTP status only; CLI success alone is not HTTP 200. */
  status?: (outcome: GithubRemoteOutcome<T>) => number | undefined;
  now?: () => number;
  /** Provide a sink without loading the default debug logger. */
  emit?: (category: string, event: string, data: Record<string, unknown>) => void;
}

export type GithubRemoteLedgerOutcome = 'executed' | 'cache-hit' | 'shared' | 'batched';

export interface GithubRemoteLedgerEntry {
  readonly caller: string;
  readonly outcome: GithubRemoteLedgerOutcome;
}

export interface GithubCallerUsage {
  readonly caller: string;
  readonly executed: number;
  readonly batched: number;
  readonly cacheHit: number;
  readonly shared: number;
  readonly total: number;
}

export interface GithubPrQuotaScope {
  readonly host: string;
  readonly auth: string;
}

export interface GovernedPrReadRequest {
  readonly caller: string;
  readonly quotaScope?: GithubPrQuotaScope;
  readonly target: string;
  readonly number: number;
  readonly fields: readonly string[];
}

export type GovernedPrBatchFetcher = (
  target: string,
  numbers: readonly number[],
  fields: readonly string[],
  quotaScope: GithubPrQuotaScope | undefined,
) => Promise<Record<number, unknown>>;

export interface GovernedPrBatchStore {
  readonly cache: Map<string, { value: unknown; expires: number }>;
  readonly pending: Map<string, Promise<unknown>>;
  readonly generations: Map<string, number>;
  readonly ledger: GithubRemoteLedgerEntry[];
}

export interface GovernedPrBatcherOptions {
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly beforeBatch?: (first: GovernedPrReadRequest) => void;
  readonly emit?: GithubRemoteCallOptions<Record<number, unknown>>['emit'];
  readonly status?: GithubRemoteCallOptions<Record<number, unknown>>['status'];
  readonly route?: string;
  readonly store?: GovernedPrBatchStore;
}

/** Aggregate per-caller execution, batching, in-flight share, and cache-hit counts from a ledger. */
export function summarizeGithubCallerUsage(
  entries: readonly GithubRemoteLedgerEntry[],
): Record<string, GithubCallerUsage> {
  const summary: Record<string, { caller: string; executed: number; batched: number; cacheHit: number; shared: number; total: number }> = {};
  for (const entry of entries) {
    const bucket = (summary[entry.caller] ??= {
      caller: entry.caller,
      executed: 0,
      batched: 0,
      cacheHit: 0,
      shared: 0,
      total: 0,
    });
    bucket.total += 1;
    if (entry.outcome === 'executed') bucket.executed += 1;
    else if (entry.outcome === 'batched') bucket.batched += 1;
    else if (entry.outcome === 'cache-hit') bucket.cacheHit += 1;
    else bucket.shared += 1;
  }
  return Object.fromEntries(Object.keys(summary).sort().map((caller) => [caller, summary[caller]!]));
}

export function githubScopeKey(target: string, scope?: GithubPrQuotaScope): string {
  return scope ? JSON.stringify([scope.host, scope.auth]) : JSON.stringify([target]);
}

export function githubCacheKey(
  target: string,
  scope: GithubPrQuotaScope | undefined,
  kind: string,
  key: string,
): string {
  return JSON.stringify([target, kind, key, githubScopeKey(target, scope)]);
}

/** Coalesce compatible PR queries into microtask batches, cache results by scope/fields/generation, and account per caller. */
export class GovernedPrBatcher {
  readonly ledger: GithubRemoteLedgerEntry[];
  private readonly cache: Map<string, { value: unknown; expires: number }>;
  private readonly pending: Map<string, Promise<unknown>>;
  private readonly generations: Map<string, number>;
  private readonly batches = new Map<
    string,
    { request: GovernedPrReadRequest; resolve: (value: unknown) => void; reject: (error: unknown) => void }[]
  >();

  constructor(
    private readonly fetchPrs: GovernedPrBatchFetcher,
    private readonly options: GovernedPrBatcherOptions = {},
  ) {
    this.cache = options.store?.cache ?? new Map();
    this.pending = options.store?.pending ?? new Map();
    this.generations = options.store?.generations ?? new Map();
    this.ledger = options.store?.ledger ?? [];
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private generation(target: string): number {
    return this.generations.get(target) ?? 0;
  }

  readPr(request: GovernedPrReadRequest): Promise<unknown> {
    const fields = [...new Set(request.fields)].sort();
    const key = githubCacheKey(request.target, request.quotaScope, 'pr', JSON.stringify([request.number, fields]));
    const cached = this.cache.get(key);
    if (cached && cached.expires > this.now()) {
      this.ledger.push({ caller: request.caller, outcome: 'cache-hit' });
      return Promise.resolve(cached.value);
    }
    this.cache.delete(key);

    const pending = this.pending.get(key);
    if (pending) {
      this.ledger.push({ caller: request.caller, outcome: 'shared' });
      return pending;
    }

    const generation = this.generation(request.target);
    const batchKey = JSON.stringify([
      request.target,
      githubScopeKey(request.target, request.quotaScope),
      fields,
      generation,
    ]);
    const raw = new Promise<unknown>((resolve, reject) => {
      const batch = this.batches.get(batchKey);
      const item = { request: { ...request, fields }, resolve, reject };
      if (batch) batch.push(item);
      else {
        this.batches.set(batchKey, [item]);
        queueMicrotask(() => { void this.flush(batchKey); });
      }
    });
    const promise = raw
      .then((value) => {
        if (this.generation(request.target) === generation) {
          this.cache.set(key, { value, expires: this.now() + (this.options.ttlMs ?? 30_000) });
        }
        return value;
      })
      .finally(() => {
        if (this.pending.get(key) === promise) this.pending.delete(key);
      });
    this.pending.set(key, promise);
    return promise;
  }

  invalidate(target: string): void {
    this.generations.set(target, this.generation(target) + 1);
    for (const key of this.cache.keys()) {
      if ((JSON.parse(key) as string[])[0] === target) this.cache.delete(key);
    }
    for (const key of this.pending.keys()) {
      if ((JSON.parse(key) as string[])[0] === target) this.pending.delete(key);
    }
  }

  usageByCaller(): Record<string, GithubCallerUsage> {
    return summarizeGithubCallerUsage(this.ledger);
  }

  private async flush(batchKey: string): Promise<void> {
    const batch = this.batches.get(batchKey);
    if (!batch) return;
    this.batches.delete(batchKey);
    const first = batch[0]!;
    try {
      this.options.beforeBatch?.(first.request);
      batch.forEach((item, index) => {
        this.ledger.push({ caller: item.request.caller, outcome: index === 0 ? 'executed' : 'batched' });
      });
      const values = await runGithubRemoteCall(
        {
          kind: 'graphql',
          caller: first.request.caller,
          route: this.options.route ?? 'governed-read',
          host: first.request.quotaScope?.host ?? 'unmeasured',
          ...(first.request.quotaScope ? { scopeId: first.request.quotaScope.auth } : {}),
        },
        () => this.fetchPrs(
          first.request.target,
          batch.map((item) => item.request.number),
          first.request.fields,
          first.request.quotaScope,
        ),
        {
          ...(this.options.now ? { now: this.options.now } : {}),
          ...(this.options.emit ? { emit: this.options.emit } : {}),
          ...(this.options.status ? { status: this.options.status } : {}),
        },
      );
      batch.forEach((item) => {
        if (!Object.hasOwn(values, item.request.number)) {
          item.reject(new Error(`Missing pull request ${item.request.number}`));
        } else {
          item.resolve(values[item.request.number]);
        }
      });
    } catch (error) {
      batch.forEach((item) => item.reject(error));
    }
  }
}

/** Execute the real call and record exactly one completion, including failures. Observation cannot change the result. */
export async function runGithubRemoteCall<T>(
  call: GithubRemoteCall,
  execute: () => Promise<T>,
  options: GithubRemoteCallOptions<T> = {},
): Promise<T> {
  const now = options.now ?? Date.now;
  const safeNow = (): number | undefined => {
    try { const value = now(); return Number.isFinite(value) ? value : undefined; } catch { return undefined; }
  };
  const started = safeNow();
  let outcome: GithubRemoteOutcome<T> = { failed: false };
  try {
    const result = await execute();
    outcome = { failed: false, result };
    return result;
  } catch (error) {
    outcome = { failed: true, error };
    throw error;
  } finally {
    let status: number | undefined;
    try { status = options.status?.(outcome); } catch { /* telemetry must not alter the call */ }
    const ended = safeNow();
    const data: Record<string, unknown> = {
      kind: call.kind,
      caller: call.caller,
      route: call.route,
      method: call.method ?? 'unmeasured',
      host: call.host,
      scopeId: call.scopeId ?? 'unmeasured',
      runId: call.runId ?? '',
      retry: call.retry ?? 'unmeasured',
      status: status ?? 'unmeasured',
      ok: !outcome.failed,
      durationMs: started === undefined || ended === undefined ? 'unmeasured' : Math.max(0, ended - started),
    };
    try {
      const emit = options.emit;
      if (emit) {
        emit('github.transport', 'complete', data);
      } else {
        const { debug } = await import('../debug/log.js');
        debug.log('github.transport', 'complete', data);
      }
    } catch { /* telemetry must not alter the call */ }
  }
}

/** Only a real GitHub remote belongs in the Git transport denominator. */
export function isGithubGitRemote(remote: string): boolean {
  let host: string | undefined;
  if (remote.includes('://')) {
    try {
      const url = new URL(remote);
      if (!['http:', 'https:', 'ssh:', 'git:'].includes(url.protocol)) return false;
      host = url.hostname;
    } catch { return false; }
  } else {
    host = /^(?:[^@\s]+@)?([^:/\s]+):[^\s]+$/.exec(remote)?.[1];
  }
  return host === 'github.com' || host === 'ssh.github.com';
}
