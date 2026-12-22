// SUBAGENT-VERB-WATCH-L0: capability adapter for the pending seven-verbs subagent door.
// Observation: refusal/rotation rows and the shared pool receipt. Decision: explicit read capability + live pace.
// Recovery: next policy-ordered brain on exhausted pace; otherwise surface the failure to the pool.
import { AgentRegistry } from '../../agent/registry.js';
import type { AgentSpawnOpts } from '../../agent/types.js';
import { shippedVerbCatalog, standaloneVerbUnit } from '../../graph-runner/verb-catalog.js';
import { verbProvenance } from '../../graph-runner/verb-provenance.js';
import type { FleetPool, FleetPoolPorts, PoolEnvelope } from '../../worker/fleet-pool.js';
import type { WatchUnitOutput } from '../../../scripts/graph-units/verbs/watch.js';

export interface WatchBrain {
  readonly id: string;
  readonly options: Pick<AgentSpawnOpts, 'provider' | 'maxTurns'>;
  /** Live pacing fact, not a cached launch preference. */
  pace(): number;
}
export interface WatchL0Ports {
  readonly registry: AgentRegistry;
  /** Already ordered by the existing brain policy. This adapter does not place work. */
  brains(): readonly WatchBrain[];
  /** Trusted host capability: read ledgers/CLI for this envelope; no model-supplied command or path. */
  observe(env: PoolEnvelope): Promise<WatchUnitOutput>;
  row(row: { runId: string; kind: 'over-reach' | 'rotation'; line: string }): void;
}

/** Integration seam for SUBAGENT-SEVEN-VERBS-LIVE. Only the existing pool may place the unit. */
export function launchWatchL0(pool: FleetPool, env: PoolEnvelope) {
  return pool.launch({ ...env, workKind: 'watch', shape: 'light', bodies: ['in-process'],
    size: { ...env.size, needsWorkspace: false } });
}

export function createWatchL0Runner(ports: WatchL0Ports): FleetPoolPorts['run'] {
  return async (env, body, ctx) => {
    if (env.workKind !== 'watch' || body.kind !== 'in-process') throw new Error('L0 requires a watch subagent');
    const { catalog } = shippedVerbCatalog();
    const unit = catalog && standaloneVerbUnit(catalog, env.workKind);
    if (!unit) throw new Error('Watch unit missing from the verb catalog');
    let observation: Promise<WatchUnitOutput> | undefined;
    let overReach = 0;
    const tried = new Set<string>();
    while (!ctx.signal.aborted) {
      const brain = ports.brains().find(b => !tried.has(b.id));
      if (!brain) throw new Error('L0 watch has no paced brain available');
      tried.add(brain.id);
      const rotate = () => ports.row({ runId: env.taskId, kind: 'rotation', line: 'L0 watch brain exhausted; rotating by pace.' });
      if (!(brain.pace() > 0)) { rotate(); continue; }
      const handle = ports.registry.spawn({
        provider: brain.options.provider,
        maxTurns: brain.options.maxTurns,
        definition: { name: 'watch-l0', systemPrompt: 'Observe with WatchObserve and report the result. File writes are unavailable.',
          tools: ['WatchObserve'], omitInheritedContext: true },
        // No cwd, inherited tool dispatcher, file tools, or workspace allocator crosses this boundary.
        prompt: env.prompt,
        correlationId: env.taskId,
        tools: [{ name: 'WatchObserve', description: 'Read the assigned watch condition from ledgers or CLI.', parameters: { type: 'object', properties: {} } }],
        // Host-owned catalog: no implicit tools (e.g. the context tool) join the observation-only capability.
        exactToolCatalog: true,
        refuseToolCall: name => {
          if (name === 'WatchObserve') return undefined;
          overReach++;
          const line = 'Refused: L0 watch permits observation only (over-reach).';
          ports.row({ runId: env.taskId, kind: 'over-reach', line });
          return line;
        },
        dispatchTool: async name => {
          if (ctx.signal.aborted) throw new Error('L0 watch cancelled');
          if (name !== 'WatchObserve') throw new Error('L0 watch capability boundary violated');
          observation ??= ports.observe(env);
          return observation;
        },
      });
      const abort = () => { ports.registry.abort(handle.task.id); };
      ctx.signal.addEventListener('abort', abort, { once: true });
      if (ctx.signal.aborted) abort();
      let error: string | undefined;
      try {
        for await (const event of handle.events) {
          ctx.heartbeat();
          if (event.type === 'error') error = event.message;
        }
      } finally { ctx.signal.removeEventListener('abort', abort); }
      if (ctx.signal.aborted) throw new Error('L0 watch cancelled');
      if (error || handle.task.state !== 'done') {
        if (!(brain.pace() > 0)) { rotate(); continue; }
        throw new Error(error ?? 'L0 watch subagent did not complete');
      }
      if (!observation) throw new Error('L0 watch completed without observation');
      const answer = await observation;
      // Same receipt fields as the other verb bodies. The pool stores it; the model cannot write it.
      const receipt = { verb: 'watch', graphId: unit.call.split('@')[0], runId: env.taskId, node: 'watch',
        ...verbProvenance('subagent', handle.task.id, answer.evidence), result: answer.result,
        evidence: { ...answer.evidence, isolationLevel: 'L0', workspace: null, writeTools: 0, overReach } };
      return { ok: answer.outcome === 'done', output: JSON.stringify(receipt) };
    }
    throw new Error('L0 watch cancelled');
  };
}
