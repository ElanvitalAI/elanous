// CAPSULE-LADDER-RAM-PER-RESULT · ladder step ① — a subagent (an Agent inside this eln process) as a fleet worker.
// No new process: the cheapest capsule for a short analysis, lookup or one-file review (WORKER-UNIFY §18-1).
// spawn = AgentRegistry.spawn · steer = AgentSend (queued before the child's next model call · resume when finished) ·
// collect = its final text · stop = abort. The registry row is `sub:<task id>` (kind inline-agent).
import { prepareStaticReview, staticReviewAgentOptions, type ReviewSnapshotPool, type StaticReviewRequest, type StaticReviewScope } from './subagent-static-review.js';
import { sendToAgent } from '../agent/agent-steer.js';
import { collectAgentText, type AgentRegistry } from '../agent/registry.js';
import type { AgentSpawnOpts, AgentTask } from '../agent/types.js';
import type { FleetDriver } from './fleet.js';
import { buildWorkerBrief, resolveBriefPolicy } from './worker-brief.js';
import { relaySubagentPort, type RelayPorts } from './subagent-relay.js';
import { screenTail } from './fleet-hand.js';
import { NoProgressGuard } from './no-progress-guard.js';
import { debug } from '../debug/log.js';
import { recordSubagentAutopsy, subagentAutopsyPort, type SubagentAutopsyFacts, type SubagentAutopsyPort } from './subagent-autopsy.js';

export interface SubagentRun {
  readonly id: string;
  /** Runtime facts supplied by the capsule body; absent values remain explicitly unknown. */
  readonly autopsy?: Partial<SubagentAutopsyFacts>;
  /** Settles when the agent ends: its final text, or the error / abort as `ok: false`. */
  readonly done: Promise<{ readonly ok: boolean; readonly text: string }>;
}

/** The in-process agent runtime the driver drives. Production: agentRegistrySubagentPort · test universe: a fake. */
export interface SubagentPort {
  /** Hosts with checkpoint/placement support opt into the real relay lifecycle. */
  relay?: RelayPorts;
  readonly supportsStaticReview?: true;
  spawn(input: { readonly goal: string; readonly label: string; readonly owner: string; readonly staticReview?: StaticReviewScope }): SubagentRun;
  /** Throws with the runtime's refusal line when the text was not delivered. */
  steer(id: string, text: string, from: string): string;
  abort(id: string): boolean;
  /** The brains that answered so far (AgentTask.answeredBy). */
  brains?(id: string): AgentTask['answeredBy'];
}

export function createSubagentFleetDriver(port: SubagentPort, autopsy?: SubagentAutopsyPort, snapshots?: ReviewSnapshotPool, makeL2b?: SubagentPort): FleetDriver {
  if (port.relay) port = relaySubagentPort(port, port.relay);
  if (makeL2b?.relay) makeL2b = relaySubagentPort(makeL2b, makeL2b.relay);
  const owners = new Map<string, SubagentPort>();
  const runs = new Map<string, { result: { ok: boolean; text: string } | null; done: Promise<unknown> }>();
  return {
    id: 'subagent',

    async spawn(input, _policy, emit, fleetPolicy, onPid) {
      if (!input.goal) throw new Error('a subagent needs a goal');
      const label = input.cellId ?? input.goal.slice(0, 40);
      const selected = input.params?.isolationLevel === 'L2b' ? makeL2b : port;
      if (!selected) throw new Error('blocked=needs CAPSULE-COW-OVERLAY-PATCH: L2b port is not bound');
      const request = input.params?.staticReview as StaticReviewRequest | undefined;
      if (request !== undefined && !selected.supportsStaticReview) throw new Error('L1 subagent runtime unavailable');
      const scope = request === undefined ? undefined : await prepareStaticReview(request, snapshots,
        (row) => emit({ kind: 'output', stream: 'stdout', text: JSON.stringify(row) }));
      let run: SubagentRun;
      try {
        run = selected.spawn({ goal: buildWorkerBrief(input, resolveBriefPolicy(fleetPolicy)), label, owner: input.owner, staticReview: scope });
      } catch (error) { await scope?.release(); throw error; }
      onPid?.(process.pid);
      const entry: { result: { ok: boolean; text: string } | null; done: Promise<unknown> } = { result: null, done: Promise.resolve() };
      entry.done = run.done.then((r) => r, (error: unknown) => ({ ok: false, text: error instanceof Error ? error.message : String(error) }))
        .then(async (result) => {
          let r = result;
          try {
            await scope?.release();
          } catch (error: unknown) {
            if (!scope) throw error;
            const text = error instanceof Error ? error.message : String(error);
            r = scope.finish(false, text);
          }
          if (scope && r === result) r = scope.finish(result.ok, result.text);
          if (!r.ok) {
            try {
              recordSubagentAutopsy(run.id, { level: 'unknown', refusedTools: null,
                promotionReason: null, brain: null, failureClass: 'agent-failed', ...run.autopsy, body: 'subagent' },
              autopsy ?? subagentAutopsyPort());
            } catch {
              debug.log('fleet-subagent', 'autopsy-write-failed', { job: run.id, attempts: 2, next: 'needs-human' });
              emit({ kind: 'output', stream: 'stderr', text: 'Subagent autopsy write failed after one retry; needs-human.' });
            }
          }
          entry.result = r;
          emit({ kind: 'result', ok: r.ok, summary: r.text.split('\n').filter((l) => l.trim()).at(-1) ?? '' });
        }).catch((error: unknown) => {
          const text = error instanceof Error ? error.message : String(error);
          entry.result = { ok: false, text };
          emit({ kind: 'result', ok: false, summary: text });
        });
      runs.set(run.id, entry);
      owners.set(run.id, selected);
      return { ref: run.id, registryId: `sub:${run.id}`, adopt: false };
    },

    steer: async (id, text) => (owners.get(id) ?? port).steer(id, text, 'fleet'),

    async collect(id, policy) {
      const entry = runs.get(id);
      if (!entry) throw new Error(`subagent ${id} is not in this process`);
      if (!entry.result) return {};
      const brains = (owners.get(id) ?? port).brains?.(id);
      return { tail: screenTail(entry.result.text, policy.collectTailLines), result: { ...(brains?.length ? { brains } : {}), ok: entry.result.ok, reply: entry.result.text, summary: entry.result.text.split('\n').filter((l) => l.trim()).at(-1) ?? '' } };
    },

    // A subagent shares the batch process, so its memory is that process's resident set, not a child pid.
    async rss(id) {
      if (!runs.has(id)) return null;
      const rss = process.memoryUsage().rss;
      return Number.isFinite(rss) && rss >= 0 ? rss : null;
    },

    async stop(id, reason) {
      const entry = runs.get(id);
      if (!entry) throw new Error(`subagent ${id} is not in this process`);
      if (!owners.get(id)!.abort(id)) return `subagent ${id} already ended`;
      await entry.done;
      return `subagent ${id} aborted: ${reason}`;
    },
  };
}

/** Production binding: the process AgentRegistry with the host's spawn options (definition · provider · tools). */
export function agentRegistrySubagentPort(registry: AgentRegistry, base: Omit<AgentSpawnOpts, 'prompt' | 'label'>): SubagentPort {
  return {
    supportsStaticReview: true,
    spawn({ goal, label, staticReview }) {
      const options = staticReview ? staticReviewAgentOptions(base, staticReview) : base;
      const progress = new NoProgressGuard(label), dispatch = options.dispatchTool;
      let id = '';
      const handle = registry.spawn({ ...options, prompt: goal, label,
        ...(dispatch ? { dispatchTool: (name, args, signal) => progress.run(name, args, () => dispatch(name, args, signal), () => registry.abort(id)) } : {}) });
      id = handle.task.id;
      const done = collectAgentText(handle.events).then((text) => ({ ok: true, text }), (error: unknown) => ({ ok: false, text: progress.stopped ?? (error instanceof Error ? error.message : String(error)) }));
      return { id: handle.task.id, done, autopsy: {
        level: 'unknown', brain: base.definition.model ?? null,
        refusedTools: null, promotionReason: null,
      } };
    },
    steer(id, text, from) {
      const out = sendToAgent(registry, { to: id, body: text, from });
      if (!out.ok) throw new Error(out.error);
      return `${out.delivered} → ${out.name} (corrections ${out.corrections})`;
    },
    brains: (id) => registry.get(id)?.answeredBy,
    abort: (id) => registry.abort(id),
  };
}
