// DIRECTOR-AGENT-COLLECT-IMMEDIATE — 12-19 D축 live drill: the director (coordinator seat OP) launched a repair subagent with
// the immediate `Agent` tool; the agent finished in 37s, and two minutes later the director told the operator «still running».
// AgentOutput/AgentList/AgentStop were coordinator-deferred (behind ToolSearch) — 0 AgentOutput calls in 3h of seat turns.
// This scene marks the real seat surfaces the way the REPL marks a coordinator and runs the real tier split: wherever `Agent`
// is immediate, its supervise/collect trio is immediate too, and Edit/Write stay deferred (the coordinator trim keeps working).
import { resolveDynamicSessionNativeToolSpecs, resolveSessionSurfaceProfile, type SessionSurfaceId } from '../../../session-runtime/index.js';
import { COORDINATOR_DEFERRED_TOOLS, splitDeferredToolSpecs } from '../../../session-runtime/tier-flip.js';
import type { LLMToolSpec } from '../../../llm/tool-spec.js';
import type { SimWorldScenario } from '../types.js';

const SURFACES: SessionSurfaceId[] = ['ops-ui/agent', 'ops-fleet/agent', 'control/agent', 'coding/turn'];
const stub = (name: string): LLMToolSpec => ({ name, description: name, parameters: { type: 'object', properties: {} } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DIRECTOR-AGENT-COLLECT-IMMEDIATE-PROOF',
  title: 'Coordinator seat: Agent immediate ⇒ AgentOutput/AgentList/AgentStop immediate · Edit/Write still deferred',
  async run(ctx) {
    for (const surfaceId of SURFACES) {
      const surface = resolveSessionSurfaceProfile({ preferredSurfaceId: surfaceId });
      const base = resolveDynamicSessionNativeToolSpecs({ userText: '', defaultFamilyIds: surface.defaultNativeFamilyIds, surfaceId });
      const names = new Set(base.map((spec) => spec.name));
      // The REPL adds these to every seat turn; add any the surface profile did not carry so the split sees the seat's pool.
      const pool = [...base, ...['Agent', 'AgentOutput', 'AgentList', 'AgentStop', 'Edit', 'Write'].filter((n) => !names.has(n)).map(stub)];
      const marked = pool.map((spec) => COORDINATOR_DEFERRED_TOOLS.has(spec.name) ? { ...spec, coordinatorDefer: true } : spec);
      const split = splitDeferredToolSpecs(marked);
      const immediate = new Set(split.active.map((spec) => spec.name));
      const deferred = new Set(split.deferred.map((entry) => entry.name));
      ctx.recorder.event('director-agent-collect.split', { surfaceId, agent: immediate.has('Agent'),
        collect: ['AgentOutput', 'AgentList', 'AgentStop'].map((n) => `${n}:${immediate.has(n) ? 'immediate' : 'deferred'}`) });
      if (!immediate.has('Agent')) continue;
      const hidden = ['AgentOutput', 'AgentList', 'AgentStop'].filter((n) => !immediate.has(n));
      if (hidden.length > 0) {
        const why = `${surfaceId}: Agent immediate but ${hidden.join(',')} deferred — the director can launch but not collect`;
        return { ok: false, reason: why, diff: why };
      }
      const trimmed = ['Edit', 'Write'].filter((n) => !deferred.has(n));
      if (trimmed.length > 0) {
        const why = `${surfaceId}: coordinator trim lost — ${trimmed.join(',')} immediate`;
        return { ok: false, reason: why, diff: why };
      }
    }
    return { ok: true };
  },
}];
