import type { SimWorldScenario } from '../types.js';
import { draftDoneWhen, noFolderWorld } from '../../../copilot/entry-draft.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FIRST-LINE-LOOKUP-NO-GOAL-CARD',
  title: 'First-line lookup bypasses the goal card and brain',
  async run(ctx) {
    const policy = loadCopilotPolicy();
    let calls = 0;
    const llm = async () => { calls++; return JSON.stringify({ doneWhen: [{ kind: 'file', path: 'a.md', why: 'x' }, { kind: 'file', path: 'b.md', why: 'y' }, { kind: 'file', path: 'c.md', why: 'z' }], deliverable: 'answer', questions: [] }); };
    const results: Record<string, { kind: string; calls: number }> = {};
    for (const line of ['지연된 과제 보여줘', '로봇사업부 행 알려줘', '몇 개야?', '작성된 보고서 보여줘', '만든 파일 보여줘', '무엇인가요', '보고 패키지 만들어줘', '보고서 작성해줘', '자료 정리해줘', '보고 패키지 만들어서 보여줘', '보고서를 작성한 후 보여줘', '계획 짜서 보여줘']) {
      calls = 0;
      const answer = await draftDoneWhen(line, { policy, llm, world: noFolderWorld() });
      results[line] = { kind: answer.kind, calls };
    }
    const work = new Set(['보고 패키지 만들어줘', '보고서 작성해줘', '자료 정리해줘', '보고 패키지 만들어서 보여줘', '보고서를 작성한 후 보여줘', '계획 짜서 보여줘']);
    const ok = Object.entries(results).every(([line, result]) => work.has(line) ? result.kind === 'goal' && result.calls === 1 : result.kind === 'chat' && result.calls === 0);
    ctx.recorder.event('first-line-lookup', { results, ok });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(results) };
  },
}];
