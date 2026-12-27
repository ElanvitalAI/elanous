import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { AgentRegistry } from '../../../agent/registry.js';
import { runAgent } from '../../../agent/runner.js';
import { loadSubagentBrainPolicy, type SubagentBrainWorld } from '../../../agent/brain.js';
import { BrainDoor, catalogCandidate } from '../../../kit/brain-door/live.js';
import { loadBrainDoorPolicy } from '../../../kit/brain-door/policy.js';
import type { BrainFact } from '../../../kit/brain-door/ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['GOAL-SUBAGENT-BRAIN-BY-DIFFICULTY-PROOF', 'easy', ['gemini-acp-medium']],
  ['SUBAGENT-BRAIN-HEAVY', 'heavy', ['claude-acp']],
  ['SUBAGENT-BRAIN-QUOTA', 'quota', ['glm-flash']],
  ['SUBAGENT-BRAIN-REPEATED-FAILURE', 'failure', ['gemini-acp-medium', 'glm-flash', 'glm']],
  ['SUBAGENT-BRAIN-ALL-OUT', 'all-out', []],
  ['SUBAGENT-BRAIN-EXPLICIT-ABORT', 'explicit-abort', []],
  ['SUBAGENT-BRAIN-INHERITED-ABORT', 'inherited-abort', []],
].map(([id, mode, expected]) => ({
  id: id as string, title: `Subagent runner brain routing: ${mode}`,
  async run(ctx) {
    const policy = loadSubagentBrainPolicy();
    const doorPolicy = loadBrainDoorPolicy().policy!;
    const candidates = Object.values(policy.levels).flat().map(id => catalogCandidate(doorPolicy, id)!);
    const reports: BrainFact[] = [], spent: string[] = [];
    const door = new BrainDoor({
      ledgerPath: join(ctx.universeRoot, 'brain-events.jsonl'), now: () => Date.now(), gradeSteps: () => [],
      append: fact => { reports.push(fact); },
      buildFacts: () => ({ caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {}, curvePolicy: null,
        usage: candidates.filter(c => mode === 'all-out' || (mode === 'quota' && c.id === 'gemini-acp-medium'))
          .map(c => ({ provider: c.provider, account: 'fixture', usedPercent: 100, status: 'ok' })) }),
    });
    const world: SubagentBrainWorld = {
      door, candidate: id => candidates.find(c => c.id === id) ?? null,
      // Synthetic pace: the easy subscription should be spent before others; the heavy provider wins its own tier.
      pace: payer => payer === candidates[0]!.provider ? (mode === 'heavy' ? 0.8 : 0.1) : payer === 'claude' ? 0.2 : payer === 'zai' ? 0.3 : 0.8,
      provider(id) {
        const reply = () => {
          spent.push(id);
          return mode === 'failure' && spent.length <= 2 ? 'Unable to complete the step.' : 'Completed with evidence.';
        };
        return { model: candidates.find(c => c.id === id)!.model, provider: {
          name: 'fixture', defaultModel: 'fixture', available: () => true,
          async *chat() { yield reply(); },
          async *streamChat() { yield { type: 'text' as const, delta: reply() }; },
        } };
      },
    };
    const task = new AgentRegistry().register({ name: 'brain-scene', systemPrompt: 'Complete the task.',
      effort: mode === 'heavy' ? 'high' : 'low' }, 'Return the bounded result.');
    if (mode === 'explicit-abort' || mode === 'inherited-abort') {
      let selectedCalls = 0;
      const parent = new AbortController();
      parent.signal.addEventListener('abort', () => task.controller.abort(), { once: true });
      const hang = async (signal?: AbortSignal) => {
        selectedCalls++;
        queueMicrotask(() => parent.abort());
        await new Promise<void>((_, reject) => {
          const abort = () => reject(Object.assign(new Error('Parent cancelled'), { name: 'AbortError' }));
          if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
        });
      };
      const provider = { name: 'fixture', defaultModel: 'fixture', available: () => true,
        async *chat(_messages: unknown, opts?: { signal?: AbortSignal }) { await hang(opts?.signal); },
        async *streamChat(_messages: unknown, opts?: { signal?: AbortSignal }) { await hang(opts?.signal); },
      };
      if (mode === 'inherited-abort') world.inheritedProvider = () => provider;
      const timeout = setTimeout(() => parent.abort(), 1000);
      try {
        for await (const _ of runAgent(task, { brainWorld: world, maxTurns: 1,
          ...(mode === 'explicit-abort' ? { provider } : {}) })) { /* real cancellation */ }
      } finally { clearTimeout(timeout); parent.abort(); }
      const observation = { selectedCalls, spent, reports: reports.length, state: task.state };
      ctx.recorder.event('subagent.brain.provider-abort', observation);
      return selectedCalls === 1 && spent.length === 0 && reports.length === 0 && task.state === 'aborted'
        ? { ok: true } : { ok: false, reason: 'Parent provider was replaced or cancellation was lost', diff: JSON.stringify(observation) };
    }
    const paceRows: Array<Record<string, unknown>> = [];
    const unregister = debug.registerSink({
      name: 'subagent-brain-pace-proof',
      emit(entry) {
        if (entry.category === 'agent.brain' && entry.event === 'pace' && (entry.data as Record<string, unknown> | undefined)?.task === task.id) {
          paceRows.push(entry.data as Record<string, unknown>);
        }
      },
    });
    try {
      for await (const _ of runAgent(task, { brainWorld: world, maxTurns: 1 })) { /* drain real runner */ }
    } finally {
      unregister();
    }
    const ok = JSON.stringify(spent) === JSON.stringify(expected) &&
      (mode === 'all-out' ? task.state === 'error' && task.error?.includes('Subagent brain unavailable') : task.state === 'done') &&
      reports.filter(f => f.fact === 'ok').length === (mode === 'all-out' ? 0 : 1) &&
      reports.every(f => f.consumer?.startsWith(`subagent:${mode === 'heavy' ? 'heavy' : 'easy'}:`)) &&
      (mode === 'all-out' ? paceRows.length === 0 : paceRows.some(r => r.brain === expected[expected.length - 1] && typeof r.pace === 'number' && typeof r.why === 'string' && r.why.includes('pace')));
    ctx.recorder.event('subagent.brain.proof', { spent, state: task.state, reports, paceRows });
    return ok ? { ok: true } : { ok: false, reason: 'Runner did not execute the difficulty/pace choice', diff: JSON.stringify({ spent, expected, state: task.state, error: task.error, reports, paceRows }) };
  },
}));
