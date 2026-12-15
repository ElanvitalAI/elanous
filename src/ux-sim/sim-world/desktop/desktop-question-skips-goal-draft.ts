import type { SimWorldScenario } from '../types.js';

// CUSTOMER-A-REHEARSAL-1208 D9 — the first line of an empty desktop conversation goes to the conductor's goal draft (one brain call).
// Rehearsal 2 on mbpo (13:10): «로봇사업부 과제 몇 개야?» — a plain question — waited ~15 s for the draft and came back as a GOAL
// card («Just chat instead» had to be clicked) before the chat answered. A question is a chat line: no brain call, no card.
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'DESKTOP-QUESTION-SKIPS-GOAL-DRAFT', title: 'A question as the first desktop line is a chat line at once — no goal-draft brain call, no goal card',
    async run(ctx) {
      const { draftDoneWhen, noFolderWorld } = await import(new URL('../../../copilot/entry-draft.ts', import.meta.url).href);
      const { loadCopilotPolicy } = await import(new URL('../../../copilot/goal.ts', import.meta.url).href);
      const policy = loadCopilotPolicy();
      let calls = 0;
      // a brain that would turn anything into a goal (what happened on mbpo)
      const llm = async () => { calls += 1; return JSON.stringify({ doneWhen: [{ kind: 'file', path: 'a.md', why: 'x' }, { kind: 'file', path: 'b.md', why: 'y' }, { kind: 'file', path: 'c.md', why: 'z' }], deliverable: 'answer', questions: [] }); };
      const ask = (line: string) => draftDoneWhen(line, { policy, llm, world: noFolderWorld() });
      const questions = ['로봇사업부 과제 몇 개야?', '지연된 과제는 뭐야', 'How many tasks are delayed?', '이번 주 예산 얼마야？'];
      const verdicts: Record<string, string> = {};
      for (const q of questions) verdicts[q] = (await ask(q)).kind;
      const questionCalls = calls;
      const goal = (await ask('주간 R&D 취합으로 이번 주 보고 패키지 만들어줘')).kind;
      const ok = Object.values(verdicts).every(k => k === 'chat') && questionCalls === 0 && goal === 'goal';
      ctx.recorder.event('desktop.question-skips-goal-draft.check', { ok, verdicts, questionCalls, goal });
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ verdicts, questionCalls, goal }) };
    } },
];
