import { runGithubRemoteCall } from './remote-call.js';
import { rateGate, type RateWindow } from '../kit/gh-governor/rate-window.js';

type GithubQuotaKind = 'rest' | 'graphql';
interface GithubQuotaScope { host: string; auth: string }
interface GithubRead {
  caller: string;
  quotaScope?: GithubQuotaScope;
  target: string;
  key: string;
  kind: GithubQuotaKind;
}
interface GithubPrRead {
  caller: string;
  quotaScope?: GithubQuotaScope;
  target: string;
  number: number;
  fields: readonly string[];
}
interface GithubGovernorDevice {
  read(request: GithubRead): Promise<unknown>;
  readPrs(target: string, numbers: readonly number[], fields: readonly string[], quotaScope: GithubQuotaScope | undefined): Promise<Record<number, unknown>>;
  mutate(request: GithubRead): Promise<unknown>;
}
interface GithubLedgerEntry {
  caller: string;
  outcome: 'executed' | 'cache-hit' | 'shared' | 'batched';
}

/** Process-local sharing. Supply a non-secret host/auth scope, or encode both in the target when omitting it. */
export class GithubGovernor {
  readonly ledger: GithubLedgerEntry[] = [];
  private readonly cache = new Map<string, { value: unknown; expires: number }>();
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly generations = new Map<string, number>();
  private readonly batches = new Map<string, { request: GithubPrRead; resolve: (value: unknown) => void; reject: (error: unknown) => void }[]>();
  private readonly windows = new Map<string, RateWindow>();

  constructor(private readonly device: GithubGovernorDevice, private readonly options: { now?: () => number; ttlMs?: number } = {}) {}
  private now(): number { return (this.options.now ?? Date.now)(); }
  private scope(target: string, scope?: GithubQuotaScope): string { return scope ? JSON.stringify([scope.host, scope.auth]) : JSON.stringify([target]); }
  setRateWindow(scope: GithubQuotaScope | string, window: RateWindow | null): void {
    const key = typeof scope === 'string' ? this.scope(scope) : this.scope('', scope);
    if (window) this.windows.set(key, window); else this.windows.delete(key);
  }
  private gate(target: string, scope: GithubQuotaScope | undefined, kind: GithubQuotaKind, write: boolean): void {
    const gate = rateGate(this.windows.get(this.scope(target, scope)) ?? null, kind, write, this.now(), { refreshSec: 1, restReadFloor: -1, graphqlReadFloor: -1 });
    if (gate.hold) throw new Error(gate.what);
  }
  private key(target: string, scope: GithubQuotaScope | undefined, kind: string, key: string): string { return JSON.stringify([target, kind, key, this.scope(target, scope)]); }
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
    const fields = [...new Set(request.fields)].sort();
    const key = this.key(request.target, request.quotaScope, 'pr', JSON.stringify([request.number, fields]));
    const cached = this.cached(key);
    if (cached) { this.ledger.push({ caller: request.caller, outcome: 'cache-hit' }); return Promise.resolve(cached.value); }
    const pending = this.pending.get(key);
    if (pending) { this.ledger.push({ caller: request.caller, outcome: 'shared' }); return pending; }
    const generation = this.generation(request.target);
    const batchKey = JSON.stringify([request.target, this.scope(request.target, request.quotaScope), fields, generation]);
    const raw = new Promise<unknown>((resolve, reject) => {
      const batch = this.batches.get(batchKey);
      const item = { request: { ...request, fields }, resolve, reject };
      if (batch) batch.push(item);
      else { this.batches.set(batchKey, [item]); queueMicrotask(() => { void this.flush(batchKey); }); }
    });
    const promise = raw.then(value => {
      this.store(key, request.target, generation, value);
      return value;
    }).finally(() => { if (this.pending.get(key) === promise) this.pending.delete(key); });
    this.pending.set(key, promise);
    return promise;
  }
  private async flush(batchKey: string): Promise<void> {
    const batch = this.batches.get(batchKey);
    if (!batch) return;
    this.batches.delete(batchKey);
    const first = batch[0]!;
    try {
      this.gate(first.request.target, first.request.quotaScope, 'graphql', false);
      batch.forEach((item, index) => this.ledger.push({ caller: item.request.caller, outcome: index === 0 ? 'executed' : 'batched' }));
      const values = await this.execute({ caller: first.request.caller, target: first.request.target, quotaScope: first.request.quotaScope, key: 'pr-batch', kind: 'graphql' }, () => this.device.readPrs(first.request.target, batch.map(item => item.request.number), first.request.fields, first.request.quotaScope));
      batch.forEach(item => {
        if (!Object.hasOwn(values, item.request.number)) item.reject(new Error(`Missing pull request ${item.request.number}`));
        else item.resolve(values[item.request.number]);
      });
    } catch (error) { batch.forEach(item => item.reject(error)); }
  }
  async mutate(request: GithubRead): Promise<unknown> {
    this.gate(request.target, request.quotaScope, request.kind, true);
    this.ledger.push({ caller: request.caller, outcome: 'executed' });
    const result = await runGithubRemoteCall({ kind: request.kind, caller: request.caller, route: 'governed-mutation', host: 'unmeasured' }, () => this.device.mutate(request));
    this.generations.set(request.target, this.generation(request.target) + 1);
    for (const key of this.cache.keys()) if ((JSON.parse(key) as string[])[0] === request.target) this.cache.delete(key);
    for (const key of this.pending.keys()) if ((JSON.parse(key) as string[])[0] === request.target) this.pending.delete(key);
    return result;
  }
}
