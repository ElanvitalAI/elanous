// L2: synthetic ACP prompt errors/updates enter the production hand runner.
// Process lifecycle edges are n/a: no process creation or termination changes.
import { runAcpHandTurn, AGY_ACP_HAND_SPEC } from '../../../acp/acp-hand-runner.js';
import { readLlmPackRaw } from '../../../kit/resource-facts/llm-pack-reader.js';
import { walkUse } from '../../../kit/resource-facts/llm-pack-lint.js';
import type { SimWorldScenario } from '../types.js';

interface Case {
  id: string; error?: { code: number | string; message: string }; stop?: string;
  tools?: boolean; textOnly?: boolean; failure?: string; ok?: boolean; pool?: string;
}
const cases: Case[] = [
  { id: 'GOAL-ACP-HAND-FAILURE-CLASS-POOL-PROOF', tools: true, ok: true },
  { id: 'ACP-HAND-SERVER-NOT-AUTH', error: { code: -32000, message: 'Internal server error' }, failure: 'crash' },
  { id: 'ACP-HAND-LOGIN', error: { code: -32000, message: 'Please login' }, failure: 'auth' },
  { id: 'ACP-HAND-EXPIRED', error: { code: -32000, message: 'Session expired' }, failure: 'auth' },
  { id: 'ACP-HAND-UNAUTHORIZED', error: { code: -32000, message: 'Unauthorized' }, failure: 'auth' },
  { id: 'ACP-HAND-POOL-REROUTE', error: { code: -32000, message: 'usage_limit reset after 30s' }, failure: 'usage_limit', pool: 'agy:claude-gpt' },
  { id: 'ACP-HAND-TIMEOUT', error: { code: -32000, message: 'Request timed out' }, failure: 'timeout' },
  { id: 'ACP-HAND-PROTOCOL', error: { code: -32601, message: 'Method not found' }, failure: 'protocol' },
  { id: 'ACP-HAND-GATEKEEPER', error: { code: 'AGY_GATEKEEPER_HELD', message: 'Binary held' }, failure: 'gatekeeper' },
  { id: 'ACP-HAND-REFUSAL', stop: 'refusal', failure: 'policy' },
  { id: 'ACP-HAND-TURN-CAP', stop: 'max_turn_requests', tools: true },
  { id: 'ACP-HAND-TOKEN-CAP', stop: 'max_tokens', tools: true },
  { id: 'ACP-HAND-ZERO-TOOLS', stop: 'end_turn' },
  { id: 'ACP-HAND-TEXT-ONLY', textOnly: true, ok: true },
];

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(scene => ({
  id: scene.id,
  title: `ACP hand terminal evidence: ${scene.id}`,
  async run(ctx) {
    const previous = process.env.LLM_POLICY_PACK_DIR;
    process.env.LLM_POLICY_PACK_DIR = new URL('./fixtures/acp-hand-failure/', import.meta.url).pathname;
    const terminals: Record<string, unknown>[] = [];
    try {
      const pack = readLlmPackRaw().raw!;
      const groups = (pack.accounts.agy as { groups: Record<string, { models: string[] }> }).groups;
      const models = Object.values(groups).map(group => `${group.models[0]}test`);
      const routes = {
        source: { provider: AGY_ACP_HAND_SPEC.id, model: models[0]!, cost: 'subscription' },
        target: { provider: AGY_ACP_HAND_SPEC.id, model: models[1]!, cost: 'subscription' },
      };
      let stopped = 0;
      const result = await runAcpHandTurn({
        spec: AGY_ACP_HAND_SPEC, cwd: ctx.universeRoot, prompt: 'Apply the requested code change',
        requireTools: !scene.textOnly, now: () => new Date('2026-12-21T00:00:00Z'),
        emit(kind, payload) {
          ctx.recorder.event(kind, payload as Record<string, unknown>);
          if (kind === 'turn.terminal') terminals.push(payload as Record<string, unknown>);
        },
        createAgent: () => ({
          start: async () => {}, newSession: async () => 'synthetic-session',
          getSessionModels: () => ({ currentModelId: models[0]!, availableModels: [] }),
          selectSessionModel: async () => null,
          prompt: async (_sid, _prompt, update) => {
            if (scene.error) throw scene.error;
            if (scene.tools) update?.({ sessionUpdate: 'tool_call', toolCallId: 'edit-1', title: 'Edit requested file', kind: 'edit', status: 'completed' });
            update?.({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done' } });
            return { stopReason: scene.stop ?? 'end_turn' } as Awaited<ReturnType<import('../../../acp/client.js').AcpAgent['prompt']>>;
          },
          cancel: async () => {}, stop: async () => { stopped++; },
        }),
      });
      const terminal = terminals[0];
      const status = scene.ok ? 'completed' : scene.failure ? 'failed' : 'interrupted';
      const failure = terminal?.failure as { class?: string; pool?: string } | undefined;
      const observed = { ok: result.ok, status: terminal?.status, failure: failure?.class, pool: failure?.pool, terminals: terminals.length, stopped };
      ctx.recorder.event('hand-proof', observed);
      if (result.ok !== !!scene.ok || terminal?.status !== status || failure?.class !== scene.failure || failure?.pool !== scene.pool || terminals.length !== 1 || stopped !== 1)
        return { ok: false, diff: JSON.stringify(observed) };
      if (scene.error && result.failure?.class !== scene.failure) return { ok: false, diff: 'result and terminal disagree' };
      if (scene.pool) {
        if (result.failure?.pool !== 'agy:claude-gpt' || result.failure.resetAt !== '2026-12-21T00:00:30.000Z') return { ok: false, diff: JSON.stringify(result.failure) };
        const route = walkUse(pack, 'loop-voice', step => step.payer === result.failure?.pool ? 'usage_limit' : null, routes);
        ctx.recorder.event('pool-route', { picked: route.picked, trail: route.trail });
        if (route.picked?.id !== 'route:target' || route.picked.payer !== 'agy:gemini') return { ok: false, diff: JSON.stringify(route) };
      }
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.LLM_POLICY_PACK_DIR;
      else process.env.LLM_POLICY_PACK_DIR = previous;
    }
  },
}));
