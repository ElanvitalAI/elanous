import { runBlackboard, type BoardResult } from './blackboard.js';
import { runGroupChat, type DebateResult } from './group-chat.js';
import { lintUnionSpec } from './schema.js';
import { runHandoffVerify } from './handoff-verify.js';
import { runUnionMap, type UnionLaunchPort } from './map-reduce.js';
import { runUnionPipeline } from './teammates.js';
import { loadBodyPickPolicy } from '../../worker/body-picker.js';
import type { Pool, UnionSpec } from './types.js';
import type { SubagentEnvelope, ChildResult } from '../../worker/subagent-scale-out.js';
import { redactSecretText, redactSecrets } from '../../debug/secret-redaction.js';

export { choosePattern, type PatternFacts } from './choose.js';
export interface PatternRecord {
  pattern: string;
  attempts: { who: string; task: string; result: 'ok' | 'failed' | 'cancelled'; sentBack: string | null }[];
  endReason: 'done' | 'failed' | 'cancelled';
  output?: unknown;
  debate?: DebateResult;
  board?: BoardResult;
  detail?: { status: 'done' | 'nobody fits' | 'not checked' | 'unchanged failure' | 'round limit'; result?: string; refusals?: { agent: string; reason: string }[]; openChecks?: { check: string; evidence: string }[] };
}
export interface HandoffState { goal: string; active: string; done: string; open: string; moves: number; refusals: { agent: string; reason: string }[] }
export interface PatternPorts {
  launch(request: { needs: Pool['needs']; task: SubagentEnvelope }, signal?: AbortSignal): Promise<ChildResult>;
  now(): number;
  check?(check: string, result: string, signal?: AbortSignal): Promise<{ status: 'passed' | 'failed' | 'not checked'; evidence: string }>;
  handoffState?: { read(): Promise<HandoffState | null>; write(state: HandoffState): Promise<void> };
  signal?: AbortSignal;
  record(record: PatternRecord): void | Promise<void>;
}
/** One entry, existing schedulers; board and debate results are redacted before recording. */
export async function runPattern(spec: UnionSpec, ports: PatternPorts): Promise<PatternRecord> {
  const pattern = spec.spec.topology.pattern;
  if (!['sequential', 'pipeline', 'orchestrator-workers', 'map-reduce', 'handoff', 'generator-verifier', 'group-chat', 'blackboard'].includes(pattern))
    throw new Error(`No engine for pattern: ${pattern}`);
  const errors = lintUnionSpec(spec);
  if (errors.length) throw new Error(`Invalid Union: ${errors.map(e => `${e.path}: ${e.message}`).join('; ')}`);
  const topology = spec.spec.topology;
  const normalized = { ...spec, spec: { ...spec.spec, topology: topology.pattern === 'sequential' ? { ...topology, pattern: 'pipeline' as const } : topology.pattern === 'orchestrator-workers' ? { ...topology, pattern: 'map-reduce' as const } : topology } };
  const attempts: PatternRecord['attempts'] = [];
  if (pattern === 'handoff' || pattern === 'generator-verifier') {
    const detail = ports.signal?.aborted ? { status: 'not checked' as const } : await runHandoffVerify(spec, ports, attempts);
    const record: PatternRecord = { pattern, attempts, detail, endReason: ports.signal?.aborted ? 'cancelled' : detail.status === 'done' ? 'done' : 'failed' };
    await ports.record(record);
    return record;
  }
  const poolNames = Object.keys(spec.spec.bodies);
  const port: UnionLaunchPort = {
    manifest: () => [], policy: loadBodyPickPolicy(), ledger: () => [], now: ports.now,
    picked() {}, async release() {}, async launch() { throw new Error('Unexpected picker launch'); },
    async launchPool(pool, task, signal) {
      if (ports.signal?.aborted || signal?.aborted) return { ok: false, output: '' };
      const row: PatternRecord['attempts'][number] = { who: `pool-${poolNames.indexOf(pool) + 1}`, task: `task-${attempts.length + 1}`, result: 'failed', sentBack: null };
      attempts.push(row);
      const onAbort = () => { row.result = 'cancelled'; };
      signal?.addEventListener('abort', onAbort, { once: true });
      ports.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const result = await ports.launch({ needs: spec.spec.bodies[pool]!.needs, task }, signal ?? ports.signal);
        if (!signal?.aborted && !ports.signal?.aborted) {
          row.result = result.ok ? 'ok' : 'failed';
          if (!result.ok) row.sentBack = 'The attempt failed';
        }
        return result;
      } catch {
        if (!signal?.aborted && !ports.signal?.aborted) { row.result = 'failed'; row.sentBack = 'The attempt failed'; }
        return { ok: false, output: '' };
      } finally {
        signal?.removeEventListener('abort', onAbort);
        ports.signal?.removeEventListener('abort', onAbort);
      }
    },
  };
  let endReason: PatternRecord['endReason'] = 'failed';
  let debate: DebateResult | undefined;
  let board: BoardResult | undefined;
  let output: unknown;
  if (ports.signal?.aborted) endReason = 'cancelled';
  else if (normalized.spec.topology.pattern === 'blackboard') {
    board = await runBlackboard(spec, { now: ports.now, signal: ports.signal, launch: (pool, task, signal) => port.launchPool!(pool, task, signal) });
    endReason = board.reason;
  } else if (normalized.spec.topology.pattern === 'group-chat') {
    debate = await runGroupChat(spec, (pool, task, signal) => port.launchPool!(pool, task, signal), ports.now, ports.signal);
    // Out of time or turns without a decision is not done; `debate.reason` says which budget ended it.
    endReason = debate.reason === 'cancelled' ? 'cancelled' : debate.reason === 'decision' || debate.reason === 'nothing-new' ? 'done' : 'failed';
  } else if (normalized.spec.topology.pattern === 'pipeline') {
    const result = await runUnionPipeline(normalized, port, { signal: ports.signal });
    endReason = ports.signal?.aborted ? 'cancelled' : result.outcome === 'done' ? 'done' : 'failed';
    output = Object.fromEntries(Object.entries(result.outputs).map(([name, value]) => [name, redactSecretText(value)]));
  } else {
    const result = await runUnionMap(normalized, port, { signal: ports.signal });
    endReason = ports.signal?.aborted || result.cancelled ? 'cancelled' : result.reduction.outcome === 'done' ? 'done' : 'failed';
    output = redactSecrets(result.reduction);
  }
  const record = { pattern, attempts, endReason, ...(output === undefined ? {} : { output }), ...(debate ? { debate } : {}), ...(board ? { board } : {}) };
  await ports.record(record);
  return record;
}
