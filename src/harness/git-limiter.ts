// HARNESS-GIT-PARALLEL-CAP — single process-wide concurrency limiter for tool-driven git children
// (grep · fetch · log). Concurrency comes from graphs/policies/harness-git-parallel.yaml and drops
// to pressure_concurrency (1) when the guardian (res-patrol) reports memory pressure.
// No shadow mode; no hardcoded host names or operating numbers.

import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { patrolStatePath, readPatrolState } from '../res-policy/patrol-run.js';

export interface HarnessGitParallelPolicy {
  readonly defaultConcurrency: number;
  readonly pressureConcurrency: number;
  readonly pressureStaleMin: number;
  readonly gatedSubcommands: readonly string[];
}

export interface GitLimiterStats {
  readonly active: number;
  readonly queued: number;
  readonly maxObservedActive: number;
  readonly totalStarted: number;
  readonly totalQueued: number;
}

const defaultPolicyPath = (): string => join(policiesDir(), 'harness-git-parallel.yaml');

const GIT_VALUE_FLAGS = new Set([
  '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path', '--list-cmds',
]);

const GIT_VALUE_PREFIXES = [
  '-C', '-c', '--git-dir=', '--work-tree=', '--namespace=', '--super-prefix=', '--config-env=', '--exec-path=', '--list-cmds=',
];

let cachedPolicy: HarnessGitParallelPolicy | null = null;
let pressureOverrideForTest: (() => boolean) | null = null;
const patrolStatePathScope = new AsyncLocalStorage<string>();

function requirePositiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || !Number.isInteger(value)) {
    throw new Error(`harness-git-parallel.yaml: ${field} must be an integer >= 1`);
  }
  return value;
}

function requireStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === 'string' && v.trim().length > 0)) {
    throw new Error(`harness-git-parallel.yaml: ${field} must be a non-empty string array`);
  }
  return value.map((v) => v.trim());
}

/** Load and validate the host policy for git child concurrency. */
export function loadHarnessGitParallelPolicy(policyPath = defaultPolicyPath()): HarnessGitParallelPolicy {
  const isDefault = policyPath === defaultPolicyPath();
  if (isDefault && cachedPolicy) return cachedPolicy;
  const raw = parse(readFileSync(policyPath, 'utf8')) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`harness-git-parallel.yaml: expected object at ${policyPath}`);
  }
  const policy: HarnessGitParallelPolicy = {
    defaultConcurrency: requirePositiveInt(raw.default_concurrency, 'default_concurrency'),
    pressureConcurrency: requirePositiveInt(raw.pressure_concurrency, 'pressure_concurrency'),
    pressureStaleMin: requirePositiveInt(raw.pressure_stale_min, 'pressure_stale_min'),
    gatedSubcommands: requireStringArray(raw.gated_subcommands, 'gated_subcommands'),
  };
  if (isDefault) cachedPolicy = policy;
  return policy;
}

/** Extract the gated git subcommand from an argv array, or null if not a gated git call. */
export function extractGatedGitSubcommand(
  command: readonly string[],
  gatedSubcommands: readonly string[] = loadHarnessGitParallelPolicy().gatedSubcommands,
): string | null {
  if (command.length < 2) return null;
  const bin = basename(command[0] ?? '').replace(/\.exe$/i, '');
  if (bin !== 'git') return null;

  let i = 1;
  while (i < command.length) {
    const arg = command[i]!;
    if (arg === '--') return null;
    if (GIT_VALUE_FLAGS.has(arg)) {
      i += 2;
      continue;
    }
    if (arg.startsWith('-')) {
      if (GIT_VALUE_PREFIXES.some((prefix) => arg.startsWith(prefix))) {
        i += 1;
        continue;
      }
      i += 1;
      continue;
    }
    return gatedSubcommands.includes(arg) ? arg : null;
  }
  return null;
}

/** Extract a gated git subcommand from a shell command string (e.g. Bash tool), or null. */
export function extractGatedGitSubcommandFromShellLine(
  commandLine: string,
  gatedSubcommands: readonly string[] = loadHarnessGitParallelPolicy().gatedSubcommands,
): string | null {
  const trimmed = commandLine.trim();
  if (!trimmed) return null;
  // Match leading `git ...` or chained `&& git ...` / `; git ...` / `| git ...`
  const segments = trimmed.split(/(?:&&|\|\||;|\|)/);
  for (const segment of segments) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    const sub = extractGatedGitSubcommand(tokens, gatedSubcommands);
    if (sub) return sub;
  }
  return null;
}

function isMemoryPressureRule(ruleOrKey: string): boolean {
  return ruleOrKey === 'memory-low'
    || ruleOrKey === 'memory-warn'
    || ruleOrKey.startsWith('memory-low:')
    || ruleOrKey.startsWith('memory-warn:');
}

/** Read guardian's res-patrol state to determine whether the host is currently under memory pressure. */
export function isGuardianMemoryPressure(opts: { now?: number; statePath?: string; policy?: HarnessGitParallelPolicy } = {}): boolean {
  if (pressureOverrideForTest) return pressureOverrideForTest();
  const policy = opts.policy ?? loadHarnessGitParallelPolicy();
  const nowMs = opts.now ?? Date.now();
  const staleMs = policy.pressureStaleMin * 60_000;
  const path = opts.statePath ?? patrolStatePathScope.getStore() ?? patrolStatePath(effectiveInstanceRoot());
  const state = readPatrolState(path);

  if (state.lastTick) {
    const tickAtMs = Date.parse(state.lastTick.at);
    if (Number.isFinite(tickAtMs) && nowMs - tickAtMs <= staleMs) {
      if (state.lastTick.findings.some((f) => isMemoryPressureRule(f.rule) || isMemoryPressureRule(f.key))) {
        return true;
      }
    }
  }

  for (const [key, entry] of Object.entries(state.active)) {
    if (!isMemoryPressureRule(key)) continue;
    const lastAtMs = Date.parse(entry);
    if (Number.isFinite(lastAtMs) && nowMs - lastAtMs <= staleMs) {
      return true;
    }
  }

  return false;
}

/** Current effective concurrency cap from host policy and guardian memory pressure state. */
export function currentGitLimiterCap(opts: { now?: number; statePath?: string } = {}): { cap: number; pressure: boolean } {
  const policy = loadHarnessGitParallelPolicy();
  const pressure = isGuardianMemoryPressure({ ...opts, policy });
  return {
    cap: pressure ? policy.pressureConcurrency : policy.defaultConcurrency,
    pressure,
  };
}

interface Waiter {
  readonly subcommand: string;
  readonly grant: () => void;
  readonly cancel: (err: Error) => void;
  onAbort?: () => void;
  readonly signal?: AbortSignal;
}

class GitParallelLimiter {
  private active = 0;
  private maxObservedActive = 0;
  private totalStarted = 0;
  private totalQueued = 0;
  private readonly queue: Waiter[] = [];

  stats(): GitLimiterStats {
    return {
      active: this.active,
      queued: this.queue.length,
      maxObservedActive: this.maxObservedActive,
      totalStarted: this.totalStarted,
      totalQueued: this.totalQueued,
    };
  }

  resetForTest(): void {
    this.active = 0;
    this.maxObservedActive = 0;
    this.totalStarted = 0;
    this.totalQueued = 0;
    while (this.queue.length > 0) {
      const waiter = this.queue.shift()!;
      if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort);
    }
  }

  private drain(): void {
    while (this.queue.length > 0) {
      const { cap, pressure } = currentGitLimiterCap();
      if (this.active >= cap) break;
      const waiter = this.queue.shift()!;
      if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort);
      if (waiter.signal?.aborted) {
        waiter.cancel(new DOMException('Aborted while waiting for git limiter', 'AbortError'));
        continue;
      }
      this.active += 1;
      this.totalStarted += 1;
      if (this.active > this.maxObservedActive) this.maxObservedActive = this.active;
      debug.log('harness.git', 'start', {
        subcommand: waiter.subcommand,
        active: this.active,
        cap,
        queued: this.queue.length,
        pressure,
      });
      waiter.grant();
    }
  }

  private acquire(subcommand: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(new DOMException('Aborted before acquiring git limiter', 'AbortError'));
    }
    const { cap, pressure } = currentGitLimiterCap();
    if (this.active < cap && this.queue.length === 0) {
      this.active += 1;
      this.totalStarted += 1;
      if (this.active > this.maxObservedActive) this.maxObservedActive = this.active;
      debug.log('harness.git', 'start', {
        subcommand,
        active: this.active,
        cap,
        queued: 0,
        pressure,
      });
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      this.totalQueued += 1;
      const waiter: Waiter = {
        subcommand,
        grant: resolve,
        cancel: reject,
        signal,
      };
      if (signal) {
        const onAbort = () => {
          const idx = this.queue.indexOf(waiter);
          if (idx >= 0) this.queue.splice(idx, 1);
          reject(new DOMException('Aborted while waiting for git limiter', 'AbortError'));
        };
        waiter.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.queue.push(waiter);
      debug.log('harness.git', 'queued', {
        subcommand,
        active: this.active,
        cap,
        queued: this.queue.length,
        pressure,
      });
    });
  }

  async acquireSlot(subcommand: string, opts: { signal?: AbortSignal } = {}): Promise<() => void> {
    await this.acquire(subcommand, opts.signal);
    const startedAt = Date.now();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      debug.log('harness.git', 'done', {
        subcommand,
        active: this.active,
        queued: this.queue.length,
        durationMs: Date.now() - startedAt,
      });
      this.drain();
    };
  }

  async run<T>(subcommand: string, fn: () => Promise<T>, opts: { signal?: AbortSignal } = {}): Promise<T> {
    const release = await this.acquireSlot(subcommand, opts);
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

const sharedLimiter = new GitParallelLimiter();

/** Acquire a git limiter slot for an argv command if it is a gated git subcommand; returns an idempotent release callback. */
export async function acquireGitLimiterForArgv(
  command: readonly string[],
  opts: { signal?: AbortSignal } = {},
): Promise<() => void> {
  const subcommand = extractGatedGitSubcommand(command);
  if (!subcommand) return () => {};
  return sharedLimiter.acquireSlot(subcommand, opts);
}

/** Execute a gated git operation through the single process-wide limiter. */
export function withGitLimiter<T>(subcommand: string, fn: () => Promise<T>, opts: { signal?: AbortSignal } = {}): Promise<T> {
  return sharedLimiter.run(subcommand, fn, opts);
}

/** Execute an argv command through the git limiter if it is a gated git subcommand (grep, fetch, log). */
export function withGitLimiterForArgv<T>(
  command: readonly string[],
  fn: () => Promise<T>,
  opts: { signal?: AbortSignal } = {},
): Promise<T> {
  const subcommand = extractGatedGitSubcommand(command);
  if (!subcommand) return fn();
  return sharedLimiter.run(subcommand, fn, opts);
}

/** Execute a shell command line through the git limiter if it invokes a gated git subcommand. */
export function withGitLimiterForShellLine<T>(
  commandLine: string,
  fn: () => Promise<T>,
  opts: { signal?: AbortSignal } = {},
): Promise<T> {
  const subcommand = extractGatedGitSubcommandFromShellLine(commandLine);
  if (!subcommand) return fn();
  return sharedLimiter.run(subcommand, fn, opts);
}

export function getGitLimiterStats(): GitLimiterStats {
  return sharedLimiter.stats();
}

export function setGitLimiterMemoryPressureForTest(fn?: (() => boolean) | null): void {
  pressureOverrideForTest = fn ?? null;
}

/** Run an async scope with a dedicated guardian patrol state path (for isolated universe tests). */
export function withGitLimiterPatrolStatePath<T>(statePath: string, fn: () => Promise<T>): Promise<T> {
  return patrolStatePathScope.run(statePath, fn);
}

export function resetGitLimiterForTest(): void {
  cachedPolicy = null;
  pressureOverrideForTest = null;
  sharedLimiter.resetForTest();
}
