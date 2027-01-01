import { mock } from 'bun:test';
import { stringify } from 'yaml';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';

const id = 'SIX-WAYS-A-LOST-MEMBER-IS-NOT-AN-ANSWER';
const document = stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'lost-member' }, spec: {
  goal: 'Do four independent parts', bodies: { maker: { needs: { verbs: ['make'] } } },
  topology: { pattern: 'orchestrator-workers', map: { body: 'maker', over: { items: ['alpha', 'bravo', 'charlie', 'delta'] }, shardSize: 1, maxShards: 4, prompt: 'Work on {shard}' }, reduce: { strategy: 'concat' } },
  failure: { retry: 0 },
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'A lost chat member is not a finished part', async run(ctx) {
  const agentPath = '../../../skills/tools/agent.js';
  const real = await import(agentPath);
  const calls = new Map<string, number>();
  mock.module(agentPath, () => ({ ...real, dispatchAgent: async (args: { prompt: string }) => {
    const part = ['alpha', 'bravo', 'charlie', 'delta'].find(p => args.prompt.includes(p));
    if (!part) throw new Error(`unexpected prompt: ${args.prompt}`);
    const n = (calls.get(part) ?? 0) + 1; calls.set(part, n);
    if (part === 'bravo') return { taskId: 'refused', output: 'NOT SPAWNED — no room' };
    if (part === 'charlie' && n === 1) throw new Error('body broke off');
    return { taskId: part, output: part === 'delta' ? 'The words not spawned appear in this sentence.' : `${part} answer` };
  } }));
  try {
    const { dispatchWorkTogether } = await import('../../../skills/tools/work-together.js');
    const result = await dispatchWorkTogether({ document, why: 'person-chose' }, { surface: 'chat', agentDepth: 0, agentCwd: ctx.universeRoot } as never);
    const observed = JSON.stringify({ result, calls: Object.fromEntries(calls) });
    const rec = 'record' in result ? result.record : undefined;
    const reduction = rec?.output as { failed?: string[]; output?: string[] } | undefined;
    const checks: [boolean, string][] = [
      [result.ok === false && rec?.endReason === 'failed', 'divided job must fail when a part never started'],
      [reduction?.failed?.length === 1 && reduction.output?.length === 3, 'one part must be named missing and only three counted'],
      [calls.get('bravo') === 2, 'refused part must be tried exactly twice'],
      [calls.get('charlie') === 2 && !!reduction?.output?.includes('charlie answer'), 'broken body must be retried once and its second answer used'],
      [!!reduction?.output?.includes('The words not spawned appear in this sentence.'), 'ordinary sentence about not spawned must remain an answer'],
      [!!rec?.attempts.some(a => a.sentBack?.includes('not started')) && !!rec?.attempts.some(a => a.sentBack?.includes('body broke off')), 'record must name both losses'],
    ];
    for (const [pass, expected] of checks) if (!pass) return simWorldFailure(`Expected ${expected}; observed ${observed}`);
    ctx.recorder.event(id, { calls: Object.fromEntries(calls), record: rec });
    return { ok: true };
  } finally { mock.restore(); }
} }];
