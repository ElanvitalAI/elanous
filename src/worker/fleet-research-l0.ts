// L0 research uses the existing pool lease and receipt. Only the parent stores the row;
// the agent receives no workspace and no filesystem, shell, or delegation capability.
import { AgentRegistry, collectAgentText } from '../agent/registry.js';
import type { LLMProvider } from '../llm.js';
import { isQuotaWording } from '../llm/quota-reset.js';
import { buildWebSearchTool, dispatchWebSearch, type WebSearchToolResult } from '../skills/tools/web-search.js';
import { debug } from '../debug/log.js';
import { loadFleetPoolPolicy, type FleetPoolPorts, type PoolEnvelope } from './fleet-pool.js';

export interface ResearchBrainPort {
  next(attempted: readonly string[]): Promise<LLMProvider | undefined>;
  pace(provider: string): number;
}
export interface ResearchL0Ports {
  brain: ResearchBrainPort;
  search?: typeof dispatchWebSearch;
  registry?: AgentRegistry;
  observe?: (event: string, row: Record<string, unknown>) => void;
}

/** Placement remains exclusively fleet-pool's job. L0 cannot silently promote to a CLI body. */
export function researchL0Envelope(env: PoolEnvelope): PoolEnvelope {
  if (env.workKind !== 'research') throw new Error('L0 subagent requires the research verb');
  if (env.size?.needsWorkspace || env.argv || env.interactive) throw new Error('L0 research cannot request a workspace or execution');
  return { ...env, shape: 'light', bodies: ['in-process'] };
}

export function createResearchL0Runner(ports: ResearchL0Ports): FleetPoolPorts['run'] {
  const registry = ports.registry ?? new AgentRegistry();
  const observe = ports.observe ?? ((event, row) => debug.log('fleet-research', event, row));
  return async (env, body, ctx) => {
    researchL0Envelope(env);
    if (body.kind !== 'in-process') throw new Error('L0 research requires the subagent body');
    const attempted: string[] = [];
    const refusals: string[] = [];
    const sources = new Set<string>();
    const row = () => ({ schema: 'research-row@1', runId: env.taskId, verb: 'research', body: 'subagent',
      isolationLevel: 'L0', workspace: null, writeTools: 0, overReach: refusals.length, refusals, brains: attempted });
    while (!ctx.signal.aborted) {
      const provider = await ports.brain.next(attempted);
      if (!provider || attempted.includes(provider.name)) break;
      attempted.push(provider.name);
      if (!(ports.brain.pace(provider.name) > 0)) {
        observe('brain-paced', { runId: env.taskId, brain: provider.name });
        continue;
      }
      const refuse = (name: string): string | undefined => {
        if (name === 'WebSearch') return;
        const refusal = 'Refused: L0 research permits only WebSearch.';
        refusals.push(refusal);
        observe('over-reach', { runId: env.taskId, isolationLevel: 'L0', refusal, overReach: refusals.length });
        return refusal;
      };
      const handle = registry.spawn({
        exactToolCatalog: true,
        refuseToolCall: refuse,
        definition: { name: 'fleet-research-l0', tools: ['WebSearch'],
          systemPrompt: 'Research using WebSearch. Return a concise answer citing URLs returned by search. You have no workspace. A refused tool is over-reach; continue researching.' },
        prompt: env.prompt, correlationId: env.taskId, provider,
        tools: [buildWebSearchTool()],
        dispatchTool: async (name, args) => {
          ctx.signal.throwIfAborted();
          ctx.heartbeat();
          if (name !== 'WebSearch') return refuse(name)!;
          const result: WebSearchToolResult = await (ports.search ?? dispatchWebSearch)(args, { signal: ctx.signal });
          if (result.numHits > 0) for (const url of result.output.match(/https?:\/\/[^\s<>"\)\]]+/g) ?? []) sources.add(url);
          return result;
        },
      });
      const heartbeat = setInterval(() => ctx.heartbeat(), loadFleetPoolPolicy().leaseTtlS * 1000 / 2);
      heartbeat.unref();
      const abort = () => { registry.abort(handle.task.id); };
      ctx.signal.addEventListener('abort', abort, { once: true });
      if (ctx.signal.aborted) abort();
      try {
        const answer = await collectAgentText(handle.events);
        ctx.signal.throwIfAborted();
        const citations = [...sources].filter(url => answer.includes(url));
        if (!citations.length) return { ok: false, output: JSON.stringify({ ...row(), answer, sourceCount: sources.size, error: 'Research requires a citation from a successful search.' }) };
        const result = { ...row(), answer, citations };
        observe('completed', { runId: env.taskId, isolationLevel: 'L0', overReach: refusals.length, citations: citations.length });
        return { ok: true, output: JSON.stringify(result) };
      } catch (error) {
        if (ctx.signal.aborted || !isQuotaWording(String(error))) throw error;
        observe('brain-rotation', { runId: env.taskId, brain: provider.name, reason: 'quota-exhausted' });
      } finally {
        clearInterval(heartbeat);
        ctx.signal.removeEventListener('abort', abort);
      }
    }
    ctx.signal.throwIfAborted();
    return { ok: false, output: JSON.stringify({ ...row(), error: 'No paced research brain available.' }) };
  };
}

/** Reuse the configured provider fallback chain and the live pace curve; no model or account list here. */
export function liveResearchL0Runner(): FleetPoolPorts['run'] {
  return createResearchL0Runner({ brain: {
    async next(attempted) {
      const llm = await import('../llm.js');
      return attempted.length ? llm.nextTurnFallbackProvider(attempted) : llm.resolveDefaultProviderAsync();
    },
    pace(provider) {
      const { livePayerCurve } = require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js');
      return livePayerCurve(provider);
    },
  } });
}
