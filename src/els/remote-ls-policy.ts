// ELS-REMOTE-LS-TOLERANCE — the remote list's wait, cadence and down judgement (graphs/policies/els-remote-ls.yaml).
// A malformed pack throws, naming the field — no silent default.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export interface RemoteLsPolicy {
  /** One host's /els/ls (or read) wait before it counts as one failed answer. */
  readonly timeoutMs: number;
  /** The remote list is asked once every this many local polls. */
  readonly pollEveryTicks: number;
  /** Failed answers in a row before a host is shown down. */
  readonly downAfterFailures: number;
}

export const remoteLsPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'els-remote-ls.yaml');

function positiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error(`els-remote-ls policy: ${field} must be a positive integer`);
  return value;
}

export function parseRemoteLsPolicy(text: string): RemoteLsPolicy {
  const raw = parse(text) as { version?: unknown; remote_ls?: Record<string, unknown> } | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) throw new Error('els-remote-ls policy: version must be 1');
  const body = raw.remote_ls ?? {};
  return {
    timeoutMs: positiveInt(body.timeout_ms, 'remote_ls.timeout_ms'),
    pollEveryTicks: positiveInt(body.poll_every_ticks, 'remote_ls.poll_every_ticks'),
    downAfterFailures: positiveInt(body.down_after_failures, 'remote_ls.down_after_failures'),
  };
}

let cached: RemoteLsPolicy | undefined;
export function loadRemoteLsPolicy(path?: string): RemoteLsPolicy {
  if (!path && cached) return cached;
  const file = path ?? remoteLsPolicyPath();
  if (!existsSync(file)) throw new Error(`els-remote-ls policy missing: ${file}`);
  const policy = parseRemoteLsPolicy(readFileSync(file, 'utf8'));
  if (!path) cached = policy;
  return policy;
}

/** State-scoped lookup: prefers `<stateRoot>/graphs/policies/els-remote-ls.yaml` or `<stateRoot>/els-remote-ls.yaml` when present. */
export function loadRemoteLsPolicyForState(stateRoot: string, fallbackPath?: string): RemoteLsPolicy {
  for (const candidate of [join(stateRoot, 'graphs', 'policies', 'els-remote-ls.yaml'), join(stateRoot, 'els-remote-ls.yaml')]) {
    if (existsSync(candidate)) return parseRemoteLsPolicy(readFileSync(candidate, 'utf8'));
  }
  return loadRemoteLsPolicy(fallbackPath);
}
