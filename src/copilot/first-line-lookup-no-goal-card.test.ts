import { expect, test } from 'bun:test';
import { draftDoneWhen, noFolderWorld } from './entry-draft.js';
import { readFileSync } from 'node:fs';
import { COPILOT_GOAL_POLICY_PATH, DEFAULT_LOOKUP_TIME_NOUNS, DEFAULT_LOOKUP_WORK_VERBS, loadCopilotPolicy, parseCopilotPolicy } from './goal.js';

const policy = loadCopilotPolicy();
const answer = JSON.stringify({ doneWhen: [{ kind: 'file', path: 'a.md', why: 'x' }, { kind: 'file', path: 'b.md', why: 'y' }, { kind: 'file', path: 'c.md', why: 'z' }], deliverable: 'report', questions: [] });
for (const line of ['지연된 과제 보여줘', '로봇사업부 행 알려줘', '목록 찾아줘', '목록 출력해줘', '작성된 보고서 보여줘', '만든 파일 보여줘', '만들어진 자료 알려줘', '짠 계획 보여줘', '쓴 글 보여줘', '몇 개야?', '무엇인가요', 'What is it?']) {
  test(`chat without brain: ${line}`, async () => {
    let calls = 0;
    const result = await draftDoneWhen(line, { policy, world: noFolderWorld(), llm: async () => { calls++; return answer; } });
    expect(result.kind).toBe('chat');
    expect(calls).toBe(0);
  });
}
for (const line of ['보고 패키지 만들어줘', '보고서 작성해줘', '자료 정리해줘', '보고 패키지 만들어서 보여줘', '요약 작성해서 알려줘', '표 만들고 보여줘', '그래프 그려서 보여줘', '보고서를 작성한 후 보여줘', '표를 만든 다음에 보여줘', '자료를 정리한 뒤 보여줘', '글 써 보여줘', '계획 짜서 보여줘', '계획 짜고 보여줘', '글 써서 보여줘']) {
  test(`work still reaches brain: ${line}`, async () => {
    let calls = 0;
    const result = await draftDoneWhen(line, { policy, world: noFolderWorld(), llm: async () => { calls++; return answer; } });
    expect(result.kind).toBe('goal');
    expect(calls).toBe(1);
  });
}

// a policy without the verb / time-noun keys must use the goal.ts defaults (not an empty list) — the real entry path
const keyless = parseCopilotPolicy(readFileSync(COPILOT_GOAL_POLICY_PATH, 'utf8').split('\n')
  .filter((l) => !/^\s*lookup_(?:work_verbs|adnominal_exceptions):/u.test(l)).join('\n'));
test('keyless policy falls back to the built-in verb and time-noun lists', async () => {
  expect(keyless.clarify.lookupWorkVerbs).toEqual(DEFAULT_LOOKUP_WORK_VERBS);
  expect(keyless.clarify.lookupAdnominalExceptions).toEqual(DEFAULT_LOOKUP_TIME_NOUNS);
  for (const [line, kind] of [['보고 패키지 만들어서 보여줘', 'goal'], ['계획 짜서 보여줘', 'goal'], ['짠 계획 보여줘', 'chat'], ['보고서를 작성한 후 보여줘', 'goal'], ['작성된 보고서 보여줘', 'chat'], ['지연된 과제 보여줘', 'chat']] as const) {
    let calls = 0;
    const result = await draftDoneWhen(line, { policy: keyless, world: noFolderWorld(), llm: async () => { calls++; return answer; } });
    expect([line, result.kind, calls]).toEqual([line, kind, kind === 'goal' ? 1 : 0]);
  }
});
