import { draftDoneWhen, noFolderWorld } from '../../../copilot/entry-draft.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { COPILOT_DRAFT_PATH, handleCopilot } from '../../../nexus/api/copilot-route.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-PAGE-RESULT-WITHOUT-GOAL-CARD',
  title: 'One page starts in chat while larger orders keep their card',
  async run(ctx) {
    const policy = loadCopilotPolicy();
    let calls = 0;
    const llm = async () => { calls++; return JSON.stringify({ deliverable: 'x', doneWhen: [{ kind: 'file', path: 'x.txt', contains: 'x' }], questions: [] }); };
    for (const [line, kind] of [
      ['카페 홈페이지 만들어 줘', 'chat'], ['포스터 한 장 만들어 줘', 'chat'], ['이 사진으로 3D 만들어 줘', 'chat'],
      ['홈페이지 만들고 배포해 줘', 'goal'], ['포스터 다섯 장 만들어 줘', 'goal'], ['포스터 제작 비용 계산해 줘', 'goal'],
    ] as const) {
      const before = calls;
      const response = await handleCopilot(new Request(`http://pc${COPILOT_DRAFT_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ goal: line }) }),
        { stateRoot: ctx.universeRoot, authorize: () => true, start: () => { throw new Error('draft started work'); }, draft: (goal: string) => draftDoneWhen(goal, { policy, world: noFolderWorld(), llm }) } as never);
      const result = await response.json() as { kind: string };
      if (response.status !== 200) return { ok: false, diff: `${line}: HTTP ${response.status}` };
      ctx.recorder.event('one-page.draft', { line, kind: result.kind, calls: calls - before });
      if (result.kind !== kind || calls - before !== (kind === 'chat' ? 0 : 1)) return { ok: false, diff: `${line}: ${JSON.stringify(result)}` };
    }
    return { ok: true };
  },
}];
