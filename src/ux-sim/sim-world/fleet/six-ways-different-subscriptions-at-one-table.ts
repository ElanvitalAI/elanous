import { join } from 'node:path';
import { BrainDoor } from '../../../kit/brain-door/live.js';
import type { LLMProvider } from '../../../llm.js';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import { SubagentBrain, loadSubagentBrainPolicy, type SubagentBrainPolicy, type SubagentBrainWorld } from '../../../agent/brain.js';
import type { BrainCandidate } from '../../../kit/brain-door/door.js';
import type { PatternPorts } from '../../../kit/union-spec/run.js';
import { documentFor } from '../../../kit/union-spec/from-question.js';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-DIFFERENT-SUBSCRIPTIONS-AT-ONE-TABLE', title: 'Independent makers when subscriptions have room',
  async run(ctx) {
    // The routes, quota facts and body answers are the outside world. Selection is the shipped picker.
    const policy: SubagentBrainPolicy = { levels: { easy: ['a', 'b', 'paid'], medium: ['a', 'b', 'paid'], heavy: ['a', 'b', 'paid'] }, effort: { low: 'easy', medium: 'medium', high: 'heavy' }, defaultDifficulty: 'heavy', failuresBeforePromotion: 2, attemptsMax: 1, unknownPace: 1 };
    const candidates: Record<string, BrainCandidate> = {
      a: { id: 'a', provider: 'codex', family: 'gpt', accounts: [], billing: 'subscription', model: '', signin: null },
      b: { id: 'b', provider: 'claude', family: 'claude', accounts: [], billing: 'subscription', model: '', signin: null },
      paid: { id: 'paid', provider: 'grok', family: 'grok', accounts: [], billing: 'credit', model: '', signin: null },
    };
    for (const room of [2, 1, 0]) for (const way of ['group-chat', 'generator-verifier'] as const) {
      const calls: { id: string; maker: string; difficulty: string }[] = [], considered: string[] = [];
      const world: SubagentBrainWorld = {
        candidate: id => candidates[id] ?? null, pace: () => 0,
        door: {
          ask({ candidates: offered }: any): any {
            considered.push(...offered.map((c: BrainCandidate) => c.id));
            const pick = offered.find((c: BrainCandidate) => c.id === 'a' ? room >= 1 : c.id === 'b' ? room >= 2 : true);
            return pick ? { ...pick, ok: true } : { ok: false, refused: 'no subscription room' };
          }, report: () => ({ class: 'ok' as const, resetAt: null }),
        },
        provider(id) { return { model: id, provider: { name: candidates[id]!.provider } as any }; },
      };
      const outside: Pick<PatternPorts, 'launch'> = { async launch(request) {
        if (request.task.taskId === 'one-answer-synthesis') return { ok: true, output: 'Summary' };
        const effort = request.difficulty === 'easy' ? 'low' : request.difficulty === 'medium' ? 'medium' : 'high';
        const brain = new SubagentBrain(request.task.taskId, effort, world, policy, request.previousMakers);
        let maker: 'codex' | 'claude' | undefined;
        try {
          const output = await brain.run(async pick => {
            maker = pick.provider.name as typeof maker;
            calls.push({ id: request.task.taskId, maker: maker!, difficulty: brain.difficulty });
            if (request.task.taskId === 'reading-check') return JSON.stringify({ checks: [{ check: 'Date', status: 'passed', quote: 'April 14' }] });
            if (request.task.prompt.includes('Judge the result of somebody else')) return '{"pass":true}';
            if (way === 'generator-verifier') return 'Meeting April 14.';
            if (request.task.taskId === 'debate-3') return JSON.stringify({ answer: 'A wins', newFacts: [], decision: { choice: 'A wins', evidence: 'evidence', openDoubt: 'B may be right' } });
            return JSON.stringify({ answer: 'position', newFacts: ['evidence'] });
          }, () => false, () => false, () => {});
          return { ok: true, output, maker };
        } catch { return { ok: false, output: '', why: 'no subscription room' }; }
      } };
      const args = way === 'group-chat'
        ? { way, question: 'Compare two positions', sides: ['A', 'B'], why: 'person-chose' }
        : { way, question: 'Write a notice for April 14', checks: ['Date'], why: 'person-chose' };
      const doc = parseUnionSpec(documentFor(args as Parameters<typeof documentFor>[0]));
      if (Array.isArray(doc)) return simWorldFailure(`expected a valid document; observed ${JSON.stringify(doc)}`);
      doc.spec.bodies.reader!.needs.brain = 'fast';
      doc.spec.bodies.checker!.needs.brain = 'deep';
      const result = await dispatchWorkTogether({ document: JSON.stringify(doc), why: 'person-chose' }, { surface: 'chat' } as any, outside);
      const observed = JSON.stringify({ result, calls, considered });
      if (considered.includes('paid')) return simWorldFailure(`E1 expected no paid candidate offered; observed ${observed}`);
      if (!room) {
        if (calls.length || result.ok) return simWorldFailure(`E1 expected no bodies started and a failed run; observed ${observed}`);
        continue;
      }
      if (!result.ok || !('record' in result)) return simWorldFailure(`C1 C2 expected a completed ${way}; observed ${observed}`);
      if (calls[0]?.difficulty !== 'easy' || (way === 'generator-verifier' && calls[1]?.difficulty !== 'heavy')) return simWorldFailure(`expected fast writer and deep checker difficulty; observed ${observed}`);
      if (room === 2 && (calls.length < 2 || calls[0]!.maker === calls[1]!.maker)) return simWorldFailure(`C1 expected first two views from different makers; observed ${observed}`);
      if (room === 1 && (!result.final?.open.some(s => s.includes('All views came from one maker')) || calls.some(c => c.maker !== 'codex'))) return simWorldFailure(`C2 expected one-maker disclosure and completed work; observed ${observed}`);
      const recorded = result.record?.attempts.filter(a => a.result === 'ok').map(a => a.maker) ?? [];
      if (recorded.length < 2 || recorded.some(m => !m)) return simWorldFailure(`C1 expected the actual maker on each successful attempt including the reader; observed ${observed}`);
      ctx.recorder.event('room', { way, room, calls, recorded });
    }
    return { ok: true };
  },
}];

export const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-DIFFERENT-SUBSCRIPTIONS-AT-ONE-TABLE',
  title: 'Debate and text checks use different subscriptions',
  async run(ctx) {
    const routes = loadSubagentBrainPolicy().levels.heavy;
    const candidates: BrainCandidate[] = [
      { id: routes[0]!, provider: 'codex', model: routes[0]!, accounts: [], billing: 'subscription', signin: null },
      { id: routes[1]!, provider: 'claude', model: routes[1]!, accounts: [], billing: 'subscription', signin: null },
    ];
    const paid: BrainCandidate = { id: routes[2]!, provider: 'paid-fixture', model: routes[2]!, accounts: [], billing: 'credit', signin: null };
    let available = 2, calls = 0;
    const door = new BrainDoor({ ledgerPath: join(ctx.universeRoot, 'brain.jsonl'), now: () => Date.now(), gradeSteps: () => [], append: () => {},
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) });
    const world: SubagentBrainWorld = {
      door, candidate: id => [...candidates.slice(0, available), paid].find(c => c.id === id) ?? null, pace: () => 0,
      provider(id) {
        const c = candidates.find(x => x.id === id)!;
        const provider: LLMProvider = { name: c.provider, defaultModel: c.model, available: () => true, async *chat() {}, async *streamChat(messages) {
          calls++;
          const prompt = JSON.stringify(messages);
          let answer: string;
          if (prompt.includes('Independent text checks') || prompt.includes('exact passage from draft')) answer = JSON.stringify({ checks: [{ check: 'accurate', status: 'passed', quote: 'The answer is clear.' }] });
          else if (prompt.includes('You did not take part')) answer = JSON.stringify({ pass: true });
          else if (prompt.includes('Discuss the goal')) answer = JSON.stringify({ answer: 'view', newFacts: ['fact'], decision: { choice: 'answer', evidence: 'fact', openDoubt: 'contrary evidence' } });
          else answer = 'The answer is clear.';
          yield { type: 'text', delta: answer };
        } };
        return { model: c.model, provider };
      },
    };
    const context = { surface: 'chat' as const, agentCwd: ctx.universeRoot };
    const debate = () => dispatchWorkTogether({ way: 'group-chat', question: 'Which view?', sides: ['yes', 'no'], why: 'person-chose' }, context, undefined, world);
    const two = await debate();
    const twoRows = 'record' in two ? two.record?.attempts ?? [] : [];
    if (!two.ok || twoRows[0]?.provider !== 'claude' || twoRows[1]?.provider !== 'codex') return simWorldFailure(`two providers: expected claude then codex; observed ${JSON.stringify(two)}`);
    const checked = await dispatchWorkTogether({ way: 'generator-verifier', question: 'Write a clear answer', checks: ['accurate'], why: 'person-chose' }, context, undefined, world);
    const rows = 'record' in checked ? checked.record?.attempts ?? [] : [];
    const maker = rows.find(r => r.task === 'pattern-1');
    const checker = rows.find(r => r.task === 'reading-check');
    if (!checked.ok || maker?.provider !== 'claude' || checker?.provider !== 'codex') return simWorldFailure(`text check: expected claude maker and codex checker; observed ${JSON.stringify(checked)}`);
    available = 1;
    const one = await debate();
    if (!one.ok || !('note' in one) || one.note !== 'All views came from one provider: codex.' || !('record' in one) || one.record?.endReason !== 'done' || one.record.attempts.length < 2 || one.record.attempts.some(r => r.provider !== 'codex')) return simWorldFailure(`one provider: expected completed views from codex and disclosure; observed ${JSON.stringify(one)}`);
    available = 0;
    const before = calls, none = await debate();
    if (none.ok || calls !== before) return simWorldFailure(`no subscriptions: expected failure and no brain calls; observed ${JSON.stringify(none)} calls=${calls - before}`);
    ctx.recorder.event('subscription-views', { two: twoRows.map(r => r.provider), one: one.note, noCalls: calls === before });
    return { ok: true };
  },
}];
