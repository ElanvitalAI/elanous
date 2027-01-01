import { mock } from 'bun:test';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'SIX-WAYS-ALL-PARTS-USE-THE-SAME-GROUPS';
const shares = Array.from({ length: 3 }, (_, part) => Array.from({ length: 20 }, (_, i) => part === 2 && i === 19 ? 'The box sang a lullaby' : `${['late delivery', 'arrived late', 'delivery delayed'][part]} ${part + 1}-${i + 1}`));
const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'answers' }, spec: {
  goal: 'Sort free text answers', bodies: { maker: { needs: { verbs: ['make'] } } }, failure: { retry: 0 },
  topology: { pattern: 'orchestrator-workers', map: { body: 'maker', over: { groups: shares }, maxShards: 3, measure: true, prompt: 'Sort {shard}' }, reduce: { strategy: 'concat' } },
} });
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'Divided parts receive one common measure', async run(ctx) {
  const path = '../../../skills/tools/agent.js';
  const real = await import(path);
  let prompts: string[] = [], discrepancy = false;
  mock.module(path, () => ({ ...real, dispatchAgent: async (args: { prompt: string }) => {
    prompts.push(args.prompt);
    if (args.prompt.includes('Before the parts start')) return { taskId: 'measure', output: JSON.stringify({ groups: [{ name: 'Delivery', severity: 'high', rule: 'late', example: 'late delivery 1-1' }] }) };
    if (args.prompt.includes('Classify each original answer')) return { taskId: 'classify', output: JSON.stringify({ classified: [{ text: 'The box sang a lullaby', group: 'other' }] }) };
    const third = args.prompt.includes('The box sang a lullaby');
    return { taskId: 'part', output: JSON.stringify({ groups: [{ name: 'Delivery', count: third ? 19 : discrepancy && args.prompt.startsWith('Sort ["late delivery 1-1"') ? 19 : 20 }], other: third ? ['The box sang a lullaby'] : [] }) };
  } }));
  try {
    const { dispatchWorkTogether } = await import('../../../skills/tools/work-together.js');
    const play = () => dispatchWorkTogether({ document, why: 'person-chose' }, { surface: 'chat', agentDepth: 0, agentCwd: ctx.universeRoot } as never);
    const result = await play();
    const observed = JSON.stringify({ result, prompts });
    if (!result.ok || prompts.length !== 5) return simWorldFailure(`Expected one measure then three parts and classification; observed ${observed}`);
    if (!['late delivery 1-1', 'arrived late 2-1', 'delivery delayed 3-1', 'The box sang a lullaby'].every(s => prompts[0]!.includes(s))) return simWorldFailure(`Expected samples from all three shares before work; observed ${observed}`);
    if (!prompts.slice(1, 4).every(p => ['Delivery', 'high', 'late delivery 1-1', 'original words'].every(s => p.includes(s)))) return simWorldFailure(`Expected identical group, severity, example and original-words instruction in each part; observed ${observed}`);
    const final = 'final' in result ? result.final : undefined;
    let answer: any;
    try { answer = JSON.parse(final?.answer ?? ''); } catch { return simWorldFailure(`Expected measured JSON answer; observed ${observed}`); }
    if (JSON.stringify(answer.groups) !== JSON.stringify([{ name: 'Delivery', count: 59 }]) || answer.inputCount !== 60 || answer.counted !== 60 || final?.open.length !== 0) return simWorldFailure(`Expected Delivery 59 plus one other, total 60 with no open points; observed ${observed}`);
    if (JSON.stringify(answer.other) !== JSON.stringify(['The box sang a lullaby']) || JSON.stringify(answer.classified) !== JSON.stringify([{ text: 'The box sang a lullaby', group: 'other' }]) || !prompts[4]!.includes('The box sang a lullaby')) return simWorldFailure(`Expected unmatched original words handed to final classification; observed ${observed}`);
    discrepancy = true; prompts = [];
    const bad = await play();
    const badFinal = 'final' in bad ? bad.final : undefined;
    if (bad.ok || !badFinal?.open.includes('Count discrepancy: counted 59, expected 60, difference -1.')) return simWorldFailure(`Expected open count difference -1 and unfinished result; observed ${JSON.stringify({ bad, prompts })}`);
    ctx.recorder.event(id, { result, discrepancy: bad });
    return { ok: true };
  } finally { mock.restore(); }
} }];
