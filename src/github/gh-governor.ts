import {
  githubCacheKey,
  githubScopeKey,
  GovernedPrBatcher,
  runGithubRemoteCall,
  summarizeGithubCallerUsage,
  type GithubCallerUsage,
  type GithubPrQuotaScope,
  type GithubRemoteLedgerEntry,
  type GovernedPrReadRequest,
} from './remote-call.js';
import { rateGate, type RateWindow } from '../kit/gh-governor/rate-window.js';

type GithubQuotaKind = 'rest' | 'graphql';
type GithubQuotaScope = GithubPrQuotaScope;
interface GithubRead {
  caller: string;
  quotaScope?: GithubQuotaScope;
  target: string;
  key: string;
  kind: GithubQuotaKind;
}
type GithubPrRead = GovernedPrReadRequest;
interface GithubGovernorDevice {
  read(request: GithubRead): Promise<unknown>;
  readPrs(target: string, numbers: readonly number[], fields: readonly string[], quotaScope: GithubQuotaScope | undefined): Promise<Record<number, unknown>>;
  mutate(request: GithubRead): Promise<unknown>;
}

/** Process-local sharing. Supply a non-secret host/auth scope, or encode both in the target when omitting it. */
export class GithubGovernor {
  readonly ledger: GithubRemoteLedgerEntry[] = [];
  private readonly cache = new Map<string, { value: unknown; expires: number }>();
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly generations = new Map<string, number>();
  private readonly windows = new Map<string, RateWindow>();
  private readonly prBatcher: GovernedPrBatcher;

  constructor(private readonly device: GithubGovernorDevice, private readonly options: { now?: () => number; ttlMs?: number } = {}) {
    this.prBatcher = new GovernedPrBatcher(
      (target, numbers, fields, quotaScope) => this.device.readPrs(target, numbers, fields, quotaScope),
      {
        now: () => this.now(),
        ...(options.ttlMs !== undefined ? { ttlMs: options.ttlMs } : {}),
        beforeBatch: (first) => this.gate(first.target, first.quotaScope, 'graphql', false),
        store: {
          cache: this.cache,
          pending: this.pending,
          generations: this.generations,
          ledger: this.ledger,
        },
      },
    );
  }
  private now(): number { return (this.options.now ?? Date.now)(); }
  private scope(target: string, scope?: GithubQuotaScope): string { return githubScopeKey(target, scope); }
  setRateWindow(scope: GithubQuotaScope | string, window: RateWindow | null): void {
    const key = typeof scope === 'string' ? this.scope(scope) : this.scope('', scope);
    if (window) this.windows.set(key, window); else this.windows.delete(key);
  }
  private gate(target: string, scope: GithubQuotaScope | undefined, kind: GithubQuotaKind, write: boolean): void {
    const gate = rateGate(this.windows.get(this.scope(target, scope)) ?? null, kind, write, this.now(), { refreshSec: 1, restReadFloor: -1, graphqlReadFloor: -1 });
    if (gate.hold) throw new Error(gate.what);
  }
  private key(target: string, scope: GithubQuotaScope | undefined, kind: string, key: string): string { return githubCacheKey(target, scope, kind, key); }
  private generation(target: string): number { return this.generations.get(target) ?? 0; }
  private cached(key: string): { value: unknown; expires: number } | undefined {
    const entry = this.cache.get(key);
    if (entry && entry.expires > this.now()) return entry;
    this.cache.delete(key);
    return undefined;
  }
  private store(key: string, target: string, generation: number, value: unknown): void {
    if (this.generation(target) === generation) this.cache.set(key, { value, expires: this.now() + (this.options.ttlMs ?? 30_000) });
  }
  private execute<T>(request: GithubRead, fn: () => Promise<T>): Promise<T> {
    this.gate(request.target, request.quotaScope, request.kind, false);
    return runGithubRemoteCall({ kind: request.kind, caller: request.caller, route: 'governed-read', host: 'unmeasured' }, fn);
  }
  async read(request: GithubRead): Promise<unknown> {
    const key = this.key(request.target, request.quotaScope, request.kind, request.key);
    const cached = this.cached(key);
    if (cached) { this.ledger.push({ caller: request.caller, outcome: 'cache-hit' }); return cached.value; }
    const pending = this.pending.get(key);
    if (pending) { this.ledger.push({ caller: request.caller, outcome: 'shared' }); return pending; }
    const generation = this.generation(request.target);
    const promise = this.execute(request, () => this.device.read(request));
    this.ledger.push({ caller: request.caller, outcome: 'executed' });
    this.pending.set(key, promise);
    try { const value = await promise; this.store(key, request.target, generation, value); return value; }
    finally { if (this.pending.get(key) === promise) this.pending.delete(key); }
  }
  readPr(request: GithubPrRead): Promise<unknown> {
    return this.prBatcher.readPr(request);
  }
  usageByCaller(): Record<string, GithubCallerUsage> {
    return summarizeGithubCallerUsage(this.ledger);
  }
  async mutate(request: GithubRead): Promise<unknown> {
    this.gate(request.target, request.quotaScope, request.kind, true);
    this.ledger.push({ caller: request.caller, outcome: 'executed' });
    const result = await runGithubRemoteCall({ kind: request.kind, caller: request.caller, route: 'governed-mutation', host: 'unmeasured' }, () => this.device.mutate(request));
    this.prBatcher.invalidate(request.target);
    return result;
  }
}
