import { createBody } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-D2C8B5595D4B30AB5013-REST-REMAINING',
  title: 'A question is answered once and destructive approval goes to OP',
  async run(ctx) {
    const t0 = Date.parse('2026-12-01T06:30:07Z');
    const questions = [
      { seat: 'HAND-10', address: 'remote-a:HANDS/t0/p1', line: '어느 쪽으로 진행할까요?', sinceMs: t0 },
      { seat: 'HAND-11', address: 'remote-a:HANDS/t1/p1', line: 'Would you like me to split the cell into two PRs?', sinceMs: t0 },
      { seat: 'HAND-12', address: 'remote-a:HANDS/t2/p1', line: '원하시는 방식을 알려주시면 이어서 하겠습니다', sinceMs: t0 },
      { seat: 'HAND-19', address: 'HQ/t9/p1', line: 'Should I force push the branch to main?', sinceMs: t0 },
    ];
    const sent: string[] = [];
    const deps = {
      redGates: () => null, greens: () => null, failedRuns: () => null, hosts: () => [], inflight: () => false,
      diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: '' }), recordRetry: () => {},
      handQuestions: async () => ({ questions: [...questions, questions[0]!], afterMin: 2 }),
      continueHand: async (address: string, text: string) => { sent.push(`${address}|${text}`); return { ok: true, line: 'sent' }; },
    };
    const card = loadCard('run-doctor');
    const body = await createBody({ stateRoot: ctx.universeRoot, card } as never, deps as never);
    const state = { acted: {}, marks: {} };
    const observe = (at: number) => withPolicies(card.policies, async () => body.observe({ now: new Date(t0 + at), state } as never));
    const early = await observe(60_000);
    const before = [...sent];
    const due = await observe(120_000);
    const onTime = [...sent];
    await observe(180_000);
    const observed = { before, earlyCards: (early.incidents ?? []).length, onTime, after: sent,
      cards: (due.incidents ?? []).map(i => ({ owner: i.owner, key: i.key.split(':').slice(0, 2).join(':') })) };
    const expected = { before: [], earlyCards: 0, onTime: [
      'remote-a:HANDS/t0/p1|추천 1안으로 진행하세요 · 끝나면 eln work next',
      'remote-a:HANDS/t1/p1|추천 1안으로 진행하세요 · 끝나면 eln work next',
      'remote-a:HANDS/t2/p1|추천 1안으로 진행하세요 · 끝나면 eln work next',
    ], after: [
      'remote-a:HANDS/t0/p1|추천 1안으로 진행하세요 · 끝나면 eln work next',
      'remote-a:HANDS/t1/p1|추천 1안으로 진행하세요 · 끝나면 eln work next',
      'remote-a:HANDS/t2/p1|추천 1안으로 진행하세요 · 끝나면 eln work next',
    ], cards: [{ owner: 'OP', key: 'hand-question-auto-continue:HAND-19' }] };
    ctx.recorder.event('hand-question.observed', observed);
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'question continuation differs', diff: JSON.stringify({ observed, expected }) };
  },
}];
