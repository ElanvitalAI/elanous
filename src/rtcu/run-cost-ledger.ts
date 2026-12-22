// Observe: one cost row per capability invocation, including rejected/failed runs.
// Judge: only validated runner usage is measured; absent telemetry is unknown, never free.
// Handoff: graph/run/node + attempt identify retries; a write error propagates (no silent loss).
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { GraphCapabilityProvider } from '../graph-runner/capabilities.js';

export interface RunCostDeps { stateRoot?: string; now?: () => number; wallNow?: () => number }
export interface TokenUsage { inputTokens: number; outputTokens: number }
export interface RunCostRow {
  kind: 'rtcu.run-cost@1';
  recordedAt?: string; // Legacy attempts have no wall-clock timestamp.
  graphId: string; runId: string; nodeId: string; attemptId: string;
  outcome: string; elapsedMs: number;
  tokens: TokenUsage | null;
  usageStatus: 'reported' | 'unknown';
}

export function tokenUsage(value: unknown): TokenUsage | null {
  if (!value || typeof value !== 'object') return null;
  const { inputTokens, outputTokens } = value as TokenUsage;
  return [inputTokens, outputTokens].every(n => Number.isSafeInteger(n) && n >= 0)
    ? { inputTokens, outputTokens } : null;
}

export function readRunCosts(root: string): RunCostRow[] {
  let text: string;
  try { text = readFileSync(join(root, 'computer-use', 'run-cost.jsonl'), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line));
}

export function ledgeredComputerUse(invoke: GraphCapabilityProvider, deps: RunCostDeps = {}): GraphCapabilityProvider {
  return async context => {
    const now = deps.now ?? (() => performance.now());
    const started = now();
    let outcome = 'failed';
    let tokens: TokenUsage | null = null;
    try {
      const reply = await invoke(context);
      outcome = typeof reply.outcome === 'string' ? reply.outcome : 'failed';
      tokens = tokenUsage((reply.evidence as { tokenUsage?: unknown } | undefined)?.tokenUsage);
      return reply;
    } finally {
      const row: RunCostRow = {
        kind: 'rtcu.run-cost@1', graphId: context.graphId, runId: context.runId, nodeId: context.nodeId,
        recordedAt: new Date((deps.wallNow ?? Date.now)()).toISOString(),
        attemptId: randomUUID(), outcome, elapsedMs: Math.max(0, now() - started),
        tokens, usageStatus: tokens ? 'reported' : 'unknown',
      };
      const dir = join(deps.stateRoot ?? context.stateRoot ?? effectiveInstanceRoot(), 'computer-use');
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, 'run-cost.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 });
    }
  };
}
