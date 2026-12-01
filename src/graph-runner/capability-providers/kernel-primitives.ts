// KERNEL-PRIM-DEDUPE-KILL (0.4.3 P2) —
// Two missing graph kernel primitive nodes registered as capability contracts:
//   1. `kernel.dedupe@1` (`dedupe`) — durable duplicate-suppression ledger (1 firing per key/window)
//   2. `act.kill@1` (`act.kill`) — exact-PID verify-before-kill backed by `reaper.killExact`
// All other kernel primitives map onto existing `HARNESS_CORE_KINDS` via `kernelPrimitiveKindMap`.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { killExact as defaultKillExact, type ReapCandidate } from '../../guardian-agent/reaper.js';
import {
  emptyGraphCapabilityRegistry,
  registerGraphCapabilityContract,
  registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityContract,
  type GraphCapabilityRegistry,
} from '../capabilities.js';

export const DEDUPE_PRIMITIVE_CONTRACT: GraphCapabilityContract = Object.freeze({
  id: 'kernel.dedupe@1',
  input: {
    type: 'object',
    required: ['key'],
    properties: {
      key: { type: 'string' },
      scope: { type: 'string' },
      windowMs: { type: 'number' },
    },
  },
  output: {
    type: 'object',
    required: ['allowed', 'duplicate', 'key', 'firstSeenAt'],
    properties: {
      allowed: { type: 'boolean' },
      duplicate: { type: 'boolean' },
      key: { type: 'string' },
      firstSeenAt: { type: 'string' },
    },
  },
});

export const ACT_KILL_PRIMITIVE_CONTRACT: GraphCapabilityContract = Object.freeze({
  id: 'act.kill@1',
  input: {
    type: 'object',
    required: ['host', 'pid', 'expectedCommand'],
    properties: {
      host: { type: 'string' },
      pid: { type: 'number' },
      expectedCommand: { type: 'string' },
    },
  },
  output: {
    type: 'object',
    required: ['killed', 'skipped', 'reason', 'host', 'pid'],
    properties: {
      killed: { type: 'boolean' },
      skipped: { type: 'boolean' },
      reason: { type: 'string' },
      host: { type: 'string' },
      pid: { type: 'number' },
    },
  },
});

/** Mapping from logical kernel primitive names onto existing core kinds + the 2 new capability contracts. */
export const kernelPrimitiveKindMap: Readonly<Record<string, { readonly kind: string; readonly requires?: `${string}.${string}@${number}` }>> = Object.freeze({
  dedupe: { kind: 'capability', requires: 'kernel.dedupe@1' },
  'act.kill': { kind: 'capability', requires: 'act.kill@1' },
  observe: { kind: 'observe' },
  judge: { kind: 'judge' },
  gate: { kind: 'gate' },
  prompt: { kind: 'prompt' },
  classify: { kind: 'classify' },
  memory: { kind: 'memory' },
  hitl: { kind: 'hitl' },
  git: { kind: 'git' },
  subgraph: { kind: 'subgraph' },
  agent: { kind: 'agent' },
  notify: { kind: 'capability', requires: 'notify.channel@1' },
});

export interface DedupeLedgerRow {
  readonly scope: string;
  readonly key: string;
  readonly at: string;
  readonly runId: string;
}

export function readDedupeLedger(ledgerPath: string): DedupeLedgerRow[] {
  if (!existsSync(ledgerPath)) return [];
  const rows: DedupeLedgerRow[] = [];
  for (const line of readFileSync(ledgerPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as Partial<DedupeLedgerRow>;
      if (typeof row.scope === 'string' && typeof row.key === 'string' && typeof row.at === 'string') {
        rows.push({ scope: row.scope, key: row.key, at: row.at, runId: String(row.runId ?? '') });
      }
    } catch { /* ignore truncated tail */ }
  }
  return rows;
}

/**
 * Atomic-append duplicate suppression check:
 * returns `{ allowed: false, duplicate: true }` when `(scope, key)` was already seen within `windowMs` (or ever if no windowMs).
 */
export function checkAndRecordDedupe(input: {
  readonly ledgerPath: string;
  readonly scope: string;
  readonly key: string;
  readonly runId: string;
  readonly windowMs?: number;
  readonly now?: Date;
}): { readonly allowed: boolean; readonly duplicate: boolean; readonly firstSeenAt: string } {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const rows = readDedupeLedger(input.ledgerPath);
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    if (row.scope !== input.scope || row.key !== input.key) continue;
    const seenMs = Date.parse(row.at);
    const inWindow = input.windowMs === undefined || (Number.isFinite(seenMs) && nowMs - seenMs < input.windowMs);
    if (inWindow) {
      return { allowed: false, duplicate: true, firstSeenAt: row.at };
    }
    break;
  }
  const at = now.toISOString();
  mkdirSync(dirname(input.ledgerPath), { recursive: true, mode: 0o700 });
  appendFileSync(
    input.ledgerPath,
    `${JSON.stringify({ scope: input.scope, key: input.key, at, runId: input.runId })}\n`,
    { mode: 0o600 },
  );
  return { allowed: true, duplicate: false, firstSeenAt: at };
}

export type KillExactPort = (host: string, cands: readonly ReapCandidate[]) => { killed: number[]; skipped: number[] };

export interface KernelPrimitivesRegistryOptions {
  readonly dedupeLedgerPath: string;
  readonly now?: () => Date;
  readonly killExact?: KillExactPort;
}

/** Build a `GraphCapabilityRegistry` with both `kernel.dedupe@1` and `act.kill@1` registered. */
export function createKernelPrimitivesRegistry(opts: KernelPrimitivesRegistryOptions): GraphCapabilityRegistry {
  const nowFn = opts.now ?? (() => new Date());
  const killExactFn = opts.killExact ?? defaultKillExact;

  let registry = emptyGraphCapabilityRegistry();
  registry = registerGraphCapabilityContract(registry, DEDUPE_PRIMITIVE_CONTRACT);
  registry = registerGraphCapabilityContract(registry, ACT_KILL_PRIMITIVE_CONTRACT);

  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'kernel-dedupe-ledger',
    provides: ['kernel.dedupe@1'],
    tier: 'free',
    invoke(context) {
      const raw = (context.nodeInput ?? context.input ?? {}) as Record<string, unknown>;
      const key = typeof raw.key === 'string' ? raw.key.trim() : '';
      if (!key) {
        return { ok: false, outcome: 'failed', error: 'kernel.dedupe@1 requires non-empty string key' };
      }
      const scope = typeof raw.scope === 'string' && raw.scope.trim() ? raw.scope.trim() : context.graphId;
      const windowMs = typeof raw.windowMs === 'number' && Number.isFinite(raw.windowMs) && raw.windowMs > 0
        ? raw.windowMs
        : undefined;
      const res = checkAndRecordDedupe({
        ledgerPath: opts.dedupeLedgerPath,
        scope,
        key,
        runId: context.runId,
        ...(windowMs !== undefined ? { windowMs } : {}),
        now: nowFn(),
      });
      return {
        ok: true,
        outcome: res.allowed ? 'ok' : 'duplicate',
        result: {
          allowed: res.allowed,
          duplicate: res.duplicate,
          key,
          firstSeenAt: res.firstSeenAt,
        },
        evidence: { scope, key, duplicate: res.duplicate, firstSeenAt: res.firstSeenAt },
      };
    },
  });

  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'kernel-act-kill-exact',
    provides: ['act.kill@1'],
    tier: 'free',
    invoke(context) {
      const raw = (context.nodeInput ?? context.input ?? {}) as Record<string, unknown>;
      const host = typeof raw.host === 'string' ? raw.host.trim() : '';
      const pid = typeof raw.pid === 'number' ? raw.pid : NaN;
      const expectedCommand = typeof raw.expectedCommand === 'string' ? raw.expectedCommand.trim() : '';
      // Fail-closed: refuse PID <= 1 (never signal init/process-group 0) or missing command proof.
      if (!host || !Number.isSafeInteger(pid) || pid <= 1 || !expectedCommand) {
        return {
          ok: true,
          outcome: 'refused',
          result: {
            killed: false,
            skipped: true,
            reason: 'invalid-target-or-protected-pid',
            host: host || 'unknown',
            pid: Number.isSafeInteger(pid) ? pid : -1,
          },
          evidence: { host, pid, reason: 'invalid-target-or-protected-pid' },
        };
      }
      const candidate: ReapCandidate = {
        pid,
        pgid: pid,
        ageMs: 0,
        cpu: 0,
        command: expectedCommand,
        why: 'kernel act.kill@1',
      };
      const outcome = killExactFn(host, [candidate]);
      const killed = outcome.killed.includes(pid);
      const skipped = !killed;
      const reason = killed ? 'killed' : 'pid-command-mismatch-or-gone';
      return {
        ok: true,
        outcome: killed ? 'killed' : 'refused',
        result: { killed, skipped, reason, host, pid },
        evidence: { host, pid, expectedCommand: expectedCommand.slice(0, 60), killed, skipped, reason },
      };
    },
  });

  return registry;
}
