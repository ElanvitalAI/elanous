// FIRST-LINE-ONE-REPLY-NO-CARD — the daemon's own draft door (POST /v1/copilot/draft) reads the first line of a new conversation: a
// greeting, a one-word answer, a short question and a line to translate are chat (no card, no brain call); real work is still a card.
import { draftDoneWhen, noFolderWorld } from '../../../copilot/entry-draft.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { COPILOT_DRAFT_PATH, handleCopilot } from '../../../nexus/api/copilot-route.js';
import type { SimWorldScenario } from '../types.js';

const CHAT = ['안녕하세요!', 'Hello there', '한 단어로 인사해 줘.', 'Say hello in one word.', '몇 시야?', 'What time is it?', '「좋은 아침」 영어로 번역해 줘', 'Translate "good night" into Korean.'];
const WORK = ['홈페이지 만들어서 배포해 줘', '이 폴더의 사진을 정리해 줘', 'Make me a home page and publish it.', 'Tidy my notes.'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FIRST-LINE-ONE-REPLY-NO-CARD',
  title: 'A first line that one reply finishes is chat, without a brain call',
  async run(ctx) {
    const policy = loadCopilotPolicy();
    let calls = 0;
    // a brain that makes a file out of anything, as the real one did on 12-24
    const llm = async () => { calls += 1; return JSON.stringify({ deliverable: 'a file', doneWhen: [{ kind: 'file', path: 'hello.txt', contains: 'Hello' }], questions: [] }); };
    const seen: Record<string, string> = {};
    for (const line of [...CHAT, ...WORK]) {
      calls = 0;
      const res = await handleCopilot(new Request(`http://pc${COPILOT_DRAFT_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ goal: line }) }),
        { stateRoot: ctx.universeRoot, authorize: () => true, start: () => { throw new Error('a draft starts nothing'); }, draft: async (goal: string) => draftDoneWhen(goal, { policy, llm, world: noFolderWorld() }) } as never);
      const body = await res.json() as { kind?: string };
      seen[line] = `${body.kind}/${calls}`;
    }
    const wrong = [...CHAT.filter(l => seen[l] !== 'chat/0'), ...WORK.filter(l => seen[l] !== 'goal/1')];
    ctx.recorder.event('first-line-one-reply', { seen });
    return wrong.length ? { ok: false, diff: JSON.stringify(wrong.map(l => [l, seen[l]])) } : { ok: true };
  },
}];
