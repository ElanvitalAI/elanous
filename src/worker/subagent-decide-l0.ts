// SUBAGENT-VERB-DECIDE-L0: workspace-free execution port for the pending verb/capsule binding.
// Observation: decision/refusal rows and the ordinary fleet TaskResult/PoolNotification.
// Basis: explicit decide input and current brain pace; no filesystem capability is passed.
// Recovery: quota rotates the brain under the same task ID; exhausted supply fails explicitly.
import type { DecideOption, DecideReply } from '../graph-runner/ta-decide-make-handlers.js';
import type { FleetPoolPorts, PoolEnvelope } from './fleet-pool.js';

export interface L0Decision {
  readonly options: readonly DecideOption[];
  readonly prior?: unknown;
}
export interface L0DecisionRow extends L0Decision {
  readonly runId: string;
  readonly verb: 'decide';
  readonly isolation: 'L0';
  readonly choice: string | null;
  readonly why: string;
  readonly brain: string;
  readonly overReach: number;
}
export interface L0Refusal {
  readonly runId: string;
  readonly kind: 'over-reach';
  readonly line: string;
}
export interface L0BrainInput extends L0Decision {
  readonly runId: string;
  readonly prompt: string;
  readonly tools: readonly [];
  readonly signal: AbortSignal;
  /** Defense in depth for unsolicited tool calls; never delegates to a host tool. */
  readonly dispatchTool: (name: string) => Promise<string>;
}
export interface L0Brain {
  readonly id: string;
  /** Read current supply on each attempt, not a cached launch-time quota. */
  pace(): number;
  run(input: L0BrainInput): Promise<{ kind: 'quota' } | { kind: 'done'; decision: DecideReply }>;
}
export interface DecideL0Ports {
  readonly brains: () => readonly L0Brain[];
  /** Idempotent ledger sink keyed by runId; never exposed to the model as a file-writing tool. */
  readonly decision: (row: L0DecisionRow) => Promise<string>;
  readonly refused: (row: L0Refusal) => void;
}

/** The capsule caller supplies structured input, not a verb inferred from prompt text. */
export function decideL0Envelope(env: PoolEnvelope, decision: L0Decision): PoolEnvelope {
  validate(decision);
  if (env.size?.needsWorkspace || env.interactive || env.size?.humanInLoop || env.size?.indivisible) {
    throw new Error('L0 decide cannot downgrade a workspace or interactive requirement');
  }
  return { ...env, workKind: 'decide', shape: 'light', bodies: ['in-process'],
    artifact: false, interactive: false, size: { ...env.size, needsWorkspace: false },
    prompt: JSON.stringify({ ask: env.prompt, ...decision }) };
}

function validate(input: L0Decision): void {
  if (!Array.isArray(input.options) || !input.options.length || input.options.some(o =>
    !o || typeof o.key !== 'string' || !o.key.trim() || !Array.isArray(o.requires)
    || o.requires.some((k: unknown) => typeof k !== 'string'))
    || new Set(input.options.map(o => o.key)).size !== input.options.length) {
    throw new Error('L0 decide requires distinct non-empty options');
  }
}

/** Bind as fleet-pool's run port for decide jobs. Placement, leases and receipts remain pool-owned.
 * The runtime adapter is deliberately a port until SUBAGENT-SEVEN-VERBS-LIVE exposes L0 spawning.
 * It must use only input.tools and input.dispatchTool, with no inherited host catalog or workspace.
 */
export function createDecideL0Runner(ports: DecideL0Ports): FleetPoolPorts['run'] {
  return async (env, body, ctx) => {
    if (env.workKind !== 'decide' || body.kind !== 'in-process') throw new Error('L0 decide requires the subagent pool body');
    const input = JSON.parse(env.prompt) as L0Decision & { ask: string };
    validate(input);
    if (typeof input.ask !== 'string' || !input.ask.trim()) throw new Error('L0 decide requires an ask');
    let overReach = 0;
    const tried = new Set<string>();
    const dispatchTool = async (_name: string): Promise<string> => {
      const line = 'Refused: L0 decide has no workspace or file-write tools.';
      overReach++;
      ports.refused({ runId: env.taskId, kind: 'over-reach', line });
      return line;
    };
    for (;;) {
      ctx.signal.throwIfAborted();
      const brain = ports.brains().filter(b => !tried.has(b.id))
        .map(b => ({ b, pace: b.pace() })).filter(b => Number.isFinite(b.pace) && b.pace > 0)
        .sort((a, b) => b.pace - a.pace)[0]?.b;
      if (!brain) return { ok: false, output: 'L0 decide needs brain supply; no decision recorded.' };
      tried.add(brain.id);
      ctx.heartbeat();
      const answer = await brain.run({ runId: env.taskId, prompt: input.ask, options: input.options,
        prior: input.prior, tools: [], dispatchTool, signal: ctx.signal });
      ctx.signal.throwIfAborted();
      if (answer.kind === 'quota') continue;
      const { choice, why } = answer.decision;
      if ((choice !== null && !input.options.some(o => o.key === choice)) || typeof why !== 'string' || !why.trim()) {
        return { ok: false, output: 'L0 decide returned an invalid choice or reason; no decision recorded.' };
      }
      const row: L0DecisionRow = { runId: env.taskId, verb: 'decide', isolation: 'L0', options: input.options,
        choice, why, brain: brain.id, overReach };
      const ref = await ports.decision(row);
      return { ok: true, output: JSON.stringify({ ...row, ref }) };
    }
  };
}
