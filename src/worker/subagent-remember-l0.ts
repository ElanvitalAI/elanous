// SUBAGENT-VERB-REMEMBER-L0: integration port pending SUBAGENT-SEVEN-VERBS-LIVE.
// Observation: standard fleet receipt + verb receipt + refusal/rotation events.
// Basis: explicit remember envelope, authenticated memory binding and current brain pace.
// Recovery: quota rotates under one run ID; no available brain means no memory write.
import { join } from 'node:path';
import type { GraphMemoryBinding } from '../graph-runner/graph-memory-port.js';
import { runGraph } from '../graph-runner/runner.js';
import { lastJsonObject } from '../graph-runner/runner-primitives.js';
import { verbProvenance } from '../graph-runner/verb-provenance.js';
import type { FleetPoolPorts, PoolEnvelope } from './fleet-pool.js';

export interface RememberBrainInput {
  readonly runId: string;
  readonly prompt: string;
  readonly tools: readonly [];
  readonly signal: AbortSignal;
  readonly dispatchTool: (name: string) => Promise<string>;
}
export interface RememberBrain {
  readonly id: string;
  pace(): number;
  run(input: RememberBrainInput): Promise<{ kind: 'quota' } | {
    kind: 'done'; text: string; brain?: { provider: string; model: string };
  }>;
}
export interface RememberL0Ports {
  /** Trusted run-state storage, never passed to the brain as a workspace. */
  readonly stateRoot: string;
  readonly memory: GraphMemoryBinding;
  readonly brains: () => readonly RememberBrain[];
  readonly event: (row: { runId: string; kind: 'over-reach' | 'rotation'; line: string }) => void;
}

function requireL0(env: PoolEnvelope): void {
  if (env.size?.needsWorkspace || env.interactive || env.artifact || env.argv?.length
    || env.size?.humanInLoop || env.size?.indivisible) {
    throw new Error('L0 remember cannot downgrade a workspace, command or interactive requirement');
  }
}

/** Explicit verb input at the existing fleet-pool placement door, never inferred from prose. */
export function rememberL0Envelope(env: PoolEnvelope, key: string): PoolEnvelope {
  requireL0(env);
  if (!key.trim() || !env.prompt.trim()) throw new Error('L0 remember requires a key and prompt');
  return { ...env, workKind: 'remember', shape: 'light', bodies: ['in-process'],
    prompt: JSON.stringify({ ask: env.prompt, key: key.trim() }) };
}

/** Bind as the pool run port for remember. The pending live adapter must honor the empty
 * catalog and refusal dispatcher without inheriting host tools/cwd. This is not a new scheduler.
 */
export function createRememberL0Runner(ports: RememberL0Ports): FleetPoolPorts['run'] {
  return async (env, body, ctx) => {
    requireL0(env);
    if (env.workKind !== 'remember' || body.kind !== 'in-process') throw new Error('L0 remember requires the subagent pool body');
    const input = JSON.parse(env.prompt) as { ask?: unknown; key?: unknown };
    if (typeof input.ask !== 'string' || !input.ask.trim() || typeof input.key !== 'string' || !input.key.trim()) {
      throw new Error('L0 remember requires a key and prompt');
    }
    let overReach = 0;
    const tried = new Set<string>();
    const dispatchTool = async (_name: string) => {
      const line = 'Refused: L0 remember has no workspace or file-write tools; return the memory text.';
      overReach++;
      ports.event({ runId: env.taskId, kind: 'over-reach', line });
      return line;
    };
    for (;;) {
      ctx.signal.throwIfAborted();
      const brain = ports.brains().filter(b => !tried.has(b.id))
        .map(b => ({ b, pace: b.pace() })).filter(b => Number.isFinite(b.pace) && b.pace > 0)
        .sort((a, b) => b.pace - a.pace)[0]?.b;
      if (!brain) return { ok: false, output: 'L0 remember needs brain supply; no memory recorded.' };
      tried.add(brain.id);
      ctx.heartbeat();
      const answer = await brain.run({ runId: env.taskId, prompt: input.ask, tools: [], dispatchTool, signal: ctx.signal });
      ctx.signal.throwIfAborted();
      if (answer.kind === 'quota') {
        ports.event({ runId: env.taskId, kind: 'rotation', line: 'Brain quota exhausted; selecting available pace.' });
        continue;
      }
      if (typeof answer.text !== 'string' || !answer.text.trim()) return { ok: false, output: 'L0 remember returned empty memory text.' };
      const state = await runGraph(join(import.meta.dir, '../../graphs/units/verbs/remember.yaml'), {
        runId: env.taskId, quiet: true, signal: ctx.signal,
        input: { ask: answer.text, context: { key: input.key }, prior: {} },
        deps: { root: ports.stateRoot, memory: ports.memory },
      });
      const node = [...state.nodes].reverse().find(n => n.ok && lastJsonObject(n.output)?.result !== undefined);
      const result = node && lastJsonObject(node.output);
      if (state.status !== 'done' || !result) return { ok: false, output: 'L0 remember memory contract did not complete.' };
      // Same fields as writeVerbUnitReceipt; storage/notification remains fleet-pool owned.
      return { ok: true, output: JSON.stringify({ verb: 'remember', graphId: state.graphId, runId: state.runId,
        node: node!.nodeId, ...verbProvenance('subagent', body.id, { brain: answer.brain }),
        result: result.result, evidence: { ...(result.evidence as object), portMemory: result.portMemory,
          isolation: 'L0', workspace: null, writeTools: 0, overReach },
        ...(Object.hasOwn(result, 'undo') ? { undo: result.undo } : {}) }) };
    }
  };
}
