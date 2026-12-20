// CAPSULE-LADDER-RAM-PER-RESULT · ladder step ① — a subagent (an Agent inside this eln process) as a fleet worker.
// No new process: the cheapest capsule for a short analysis, lookup or one-file review (WORKER-UNIFY §18-1).
// spawn = AgentRegistry.spawn · steer = AgentSend (queued before the child's next model call · resume when finished) ·
// collect = its final text · stop = abort. The registry row is `sub:<task id>` (kind inline-agent).
import { sendToAgent } from '../agent/agent-steer.js';
import { collectAgentText, type AgentRegistry } from '../agent/registry.js';
import type { AgentSpawnOpts } from '../agent/types.js';
import type { FleetDriver } from './fleet.js';
import { buildWorkerBrief, resolveBriefPolicy } from './worker-brief.js';
import { screenTail } from './fleet-hand.js';

export interface SubagentRun {
  readonly id: string;
  /** Settles when the agent ends: its final text, or the error / abort as `ok: false`. */
  readonly done: Promise<{ readonly ok: boolean; readonly text: string }>;
}

/** The in-process agent runtime the driver drives. Production: agentRegistrySubagentPort · test universe: a fake. */
export interface SubagentPort {
  spawn(input: { readonly goal: string; readonly label: string; readonly owner: string }): SubagentRun;
  /** Throws with the runtime's refusal line when the text was not delivered. */
  steer(id: string, text: string, from: string): string;
  abort(id: string): boolean;
}

export function createSubagentFleetDriver(port: SubagentPort): FleetDriver {
  const runs = new Map<string, { result: { ok: boolean; text: string } | null; done: Promise<unknown> }>();
  return {
    id: 'subagent',

    async spawn(input, _policy, emit, fleetPolicy, onPid) {
      if (!input.goal) throw new Error('a subagent needs a goal');
      const label = input.cellId ?? input.goal.slice(0, 40);
      const run = port.spawn({ goal: buildWorkerBrief(input, resolveBriefPolicy(fleetPolicy)), label, owner: input.owner });
      onPid?.(process.pid);
      const entry: { result: { ok: boolean; text: string } | null; done: Promise<unknown> } = { result: null, done: Promise.resolve() };
      entry.done = run.done.then((r) => r, (error: unknown) => ({ ok: false, text: error instanceof Error ? error.message : String(error) }))
        .then((r) => {
          entry.result = r;
          emit({ kind: 'result', ok: r.ok, summary: r.text.split('\n').filter((l) => l.trim()).at(-1) ?? '' });
        });
      runs.set(run.id, entry);
      return { ref: run.id, registryId: `sub:${run.id}`, adopt: false };
    },

    steer: async (id, text) => port.steer(id, text, 'fleet'),

    async collect(id, policy) {
      const entry = runs.get(id);
      if (!entry) throw new Error(`subagent ${id} is not in this process`);
      if (!entry.result) return {};
      return { tail: screenTail(entry.result.text, policy.collectTailLines), result: { ok: entry.result.ok, summary: entry.result.text.split('\n').filter((l) => l.trim()).at(-1) ?? '' } };
    },

    async stop(id, reason) {
      const entry = runs.get(id);
      if (!entry) throw new Error(`subagent ${id} is not in this process`);
      if (!port.abort(id)) return `subagent ${id} already ended`;
      await entry.done;
      return `subagent ${id} aborted: ${reason}`;
    },
  };
}

/** Production binding: the process AgentRegistry with the host's spawn options (definition · provider · tools). */
export function agentRegistrySubagentPort(registry: AgentRegistry, base: Omit<AgentSpawnOpts, 'prompt' | 'label'>): SubagentPort {
  return {
    spawn({ goal, label }) {
      const handle = registry.spawn({ ...base, prompt: goal, label });
      const done = collectAgentText(handle.events).then((text) => ({ ok: true, text }), (error: unknown) => ({ ok: false, text: error instanceof Error ? error.message : String(error) }));
      return { id: handle.task.id, done };
    },
    steer(id, text, from) {
      const out = sendToAgent(registry, { to: id, body: text, from });
      if (!out.ok) throw new Error(out.error);
      return `${out.delivered} → ${out.name} (corrections ${out.corrections})`;
    },
    abort: (id) => registry.abort(id),
  };
}
