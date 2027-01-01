// Recovery owns attempts, never individual tool replays. The host owns L3 workspace transfer.
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import type { LLMProvider } from '../llm.js';
import { atLeast } from '../worker/work-limits.js';
import { failureMark } from './failure-mark.js';
import type { AgentTask } from './types.js';

export type FailureKind = 'tool-error' | 'test-red' | 'quota' | 'auth' | 'timeout' | 'crash';
export class SubagentFailure extends Error {
  /** `detail` = what exactly failed: tells the same failure from another one with the same message. */
  constructor(readonly kind: FailureKind, message: string, readonly detail = message) { super(message); }
}
export function classifyFailure(error: unknown): FailureKind {
  if (error instanceof SubagentFailure) return error.kind;
  const text = error instanceof Error ? error.message : String(error);
  if (/quota|rate.limit|\b429\b/i.test(text)) return 'quota';
  if (/unauthorized|authentication|\b40[13]\b/i.test(text)) return 'auth';
  if (/timeout|timed out|deadline/i.test(text)) return 'timeout';
  if (/\btest[s]? (?:RED|failed)\b/i.test(text)) return 'test-red';
  return /tool.*(?:error|failed)/i.test(text) ? 'tool-error' : 'crash';
}
export interface RecoveryPolicy { attempts: number; backoffMs: number; maxBackoffMs: number; timeoutMs: number; settleMs: number; receiptChars: number }
export function loadRecoveryPolicy(): RecoveryPolicy {
  const raw = parse(readFileSync(new URL('../../graphs/policies/subagent-recovery.yaml', import.meta.url), 'utf8'));
  const n = (key: string, min: number, max: number) => {
    if (!Number.isFinite(raw?.[key])) throw new Error(`Invalid subagent recovery policy: ${key}`);
    return Math.min(max, Math.max(min, Math.trunc(raw[key])));
  };
  return { attempts: n('attempts', 1, 10), backoffMs: n('backoff_ms', 0, 60_000),
    maxBackoffMs: n('max_backoff_ms', 0, 300_000), timeoutMs: atLeast(n('timeout_ms', 1, 86_400_000) / 60_000, 'body_wall_min') * 60_000, settleMs: n('settle_ms', 1, 60_000), receiptChars: n('receipt_chars', 256, 1_048_576) };
}
export interface RecoveryBrain { provider: LLMProvider; model?: string }
export interface RecoveryHandoff {
  taskId: string; from: 'L2'; to: 'L3'; kind: FailureKind; attempts: number;
  prompt: string; cwd?: string; definition: AgentTask['definition']; messages: AgentTask['messages']; signal: AbortSignal;
}
export interface RecoveryPorts {
  /** Host must preserve dirty files and tool permissions, and resolve only on terminal L3 completion. */
  escalate?(handoff: RecoveryHandoff): Promise<string>;
  selectBrain?(excluded: ReadonlySet<string>): Promise<RecoveryBrain | null>;
  record?(decision: Record<string, unknown>): void;
  policy?: RecoveryPolicy;
  wait?(ms: number, signal: AbortSignal): Promise<void>;
}

async function selectBrain(excluded: ReadonlySet<string>, seed: string): Promise<RecoveryBrain | null> {
  const { pickHandModel } = await import('../seat/model-by-difficulty.js');
  const { livePacing } = await import('../kit/resource-facts/llm-mix.js');
  const pacing = livePacing();
  const pick = pickHandModel('hard', provider => {
    if (excluded.has(provider)) return 1;
    const rows = pacing?.rows.filter(r => r.provider === provider && r.usedPercent !== null) ?? [];
    return rows.length ? Math.max(...rows.map(r => r.usedPercent! / 100)) : null;
  }, { seed, use: 'implementation' });
  if (pick.none || excluded.has(pick.provider)) return null;
  const { PROVIDERS } = await import('../llm.js');
  const provider = PROVIDERS[pick.provider];
  return provider?.available() ? { provider, model: pick.model } : null;
}

/** Opt-in for configured bodies; an unbound escalation is a visible failure, never a fabricated completion. */
export async function recoverSubagent(task: AgentTask, initial: RecoveryBrain,
  run: (brain: RecoveryBrain, signal: AbortSignal) => Promise<string>, ports: RecoveryPorts = {}): Promise<string> {
  const signal = task.controller.signal;
  if (!ports.policy) return run(initial, signal);
  const policy = ports.policy;
  let brain = initial;
  const excluded = new Set<string>();
  let failure = '', same = 0;
  const record = (action: string, data: Record<string, unknown> = {}) => {
    const row = { taskId: task.id, action, ...data };
    debug.log('agent.recovery', 'decision', row);
    try { ports.record?.(row); } catch { /* observer failure must not replay completed work */ }
  };
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    const controller = new AbortController();
    const attemptSignal = AbortSignal.any([signal, controller.signal]);
    const timer = setTimeout(() => controller.abort(new SubagentFailure('timeout', 'Subagent attempt deadline')), policy.timeoutMs);
    let grace: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    let unsettled = false;
    record('attempt', { attempt, provider: brain.provider.name, model: brain.model });
    try {
      const running = Promise.resolve().then(() => run(brain, attemptSignal));
      const fenced = new Promise<never>((_, reject) => {
        onAbort = () => { grace = setTimeout(() => {
          unsettled = true;
          reject(new SubagentFailure('timeout', 'Attempt did not stop; retry and escalation fenced'));
        }, policy.settleMs); };
        attemptSignal.addEventListener('abort', onAbort, { once: true });
        if (attemptSignal.aborted) onAbort();
      });
      const text = await Promise.race([running, fenced]);
      attemptSignal.throwIfAborted();
      record('completed', { attempt });
      return text;
    } catch (error) {
      if (signal.aborted) { record('cancelled', { attempt }); throw signal.reason; }
      clearTimeout(timer);
      if (grace) clearTimeout(grace);
      if (onAbort) attemptSignal.removeEventListener('abort', onAbort);
      const kind = controller.signal.aborted ? 'timeout' : classifyFailure(error);
      record('failed', { attempt, kind });
      if (unsettled) { record('needs-human', { attempt, kind, reason: 'attempt still active' }); throw error; }
      task.messages.push({ role: 'user', content: `[Recovery: ${kind}, attempt ${attempt}] Inspect existing work and tool results before continuing. Do not replay completed side effects. Repair and verify the task.` });
      // A new failure means the work moved. The same one, `attempts` times in a row, goes up a level.
      const now = failureMark(`${kind}: ${error instanceof SubagentFailure ? error.detail : error instanceof Error ? error.message : String(error)}`);
      same = now === failure ? same + 1 : 1;
      failure = now;
      if (same >= policy.attempts) {
        record('escalate', { attempt, kind, from: 'L2', to: 'L3' });
        if (!ports.escalate) {
          record('needs-human', { reason: 'L3 workspace handoff unavailable' });
          throw new Error(`needs-human: ${kind} after ${attempt} attempts; L2 -> L3 handoff unavailable; task ${task.id}; cause: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }
        try {
          const text = await ports.escalate({ taskId: task.id, from: 'L2', to: 'L3', kind, attempts: attempt,
            prompt: task.prompt, cwd: task.cwd, definition: structuredClone(task.definition), messages: structuredClone(task.messages), signal });
          signal.throwIfAborted();
          record('handoff-completed');
          return text;
        } catch (handoffError) { record('needs-human', { reason: 'L3 handoff failed' }); throw handoffError; }
      }
      if (kind === 'quota' || kind === 'auth') {
        excluded.add(brain.provider.name);
        let next: RecoveryBrain | null;
        try { next = await (ports.selectBrain?.(excluded) ?? selectBrain(excluded, task.id)); }
        catch (selectionError) { record('needs-human', { kind, reason: 'brain selection failed' }); throw selectionError; }
        if (!next || excluded.has(next.provider.name)) {
          record('needs-human', { kind, reason: 'no eligible brain' });
          throw new Error(`needs-human: ${kind}; no pace-eligible brain; task ${task.id}; cause: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }
        brain = next;
        record('switch-brain', { attempt, provider: brain.provider.name, model: brain.model });
      }
      const delayMs = Math.min(policy.maxBackoffMs, policy.backoffMs * 2 ** Math.min(attempt - 1, 30));
      record(kind === 'crash' ? 'resume' : 'retry', { attempt, kind, delayMs });
      try { await (ports.wait ?? ((ms, s) => sleep(ms, undefined, { signal: s })))(delayMs, signal); }
      catch (waitError) { record(signal.aborted ? 'cancelled' : 'needs-human', { attempt, reason: 'backoff interrupted' }); throw waitError; }
    } finally {
      clearTimeout(timer);
      if (grace) clearTimeout(grace);
      if (onAbort) attemptSignal.removeEventListener('abort', onAbort);
    }
  }
}
