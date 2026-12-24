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
for (const line of ['보고 패키지 만들어줘', '보고서 작성해줘', '자료 정리해줘', '보고 패키지 만들어서 보여줘', '요약 작성해서 알려줘', '보고서를 작성한 후 보여줘', '자료를 정리한 뒤 보여줘', '글 써 보여줘', '계획 짜서 보여줘', '계획 짜고 보여줘', '글 써서 보여줘']) {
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

// CHAT-DRAWS-TABLES-AND-PAGES — the chat draws a table and a chart itself: a goal card for a file is not what was asked.
for (const line of ['표 만들고 보여줘', '그래프 그려서 보여줘', '표를 만든 다음에 보여줘']) {
  test(`drawn in the chat: ${line}`, async () => {
    let calls = 0;
    const result = await draftDoneWhen(line, { policy, world: noFolderWorld(), llm: async () => { calls++; return answer; } });
    expect([result.kind, calls]).toEqual(['chat', 0]);
  });
}

// ae1b on the class PC, 12-24: «사이트를 열어 세 줄로 요약해 줘» got a work card first. Reading and telling is an answer.
for (const [line, kind] of [
  ['https://example.test 사이트를 열어 세 줄로 요약해 줘', 'chat'], ['이 글 번역해줘', 'chat'], ['계약서 쉽게 설명 좀 해 주세요.', 'chat'], ['세 제품을 비교해 줘', 'chat'],
  ['Summarize this page in three lines', 'chat'], ['Open the site and summarize it', 'chat'],
  ['회의록을 요약해서 파일로 저장해 줘', 'goal'], ['요약 보고서를 만들어 줘', 'goal'], ['번역 앱 만들어 줘', 'goal'], ['이 보고서 영어로 번역해 줘', 'goal'], ['Build a site to compare phones', 'goal'],
] as const) {
  test(`read and tell → ${kind}: ${line}`, async () => {
    expect((await draftDoneWhen(line, { policy, world: noFolderWorld(), llm: async () => answer })).kind).toBe(kind);
  });
}

// The table is not the end of the line: it has to be sent, kept, changed or repeated. One list (`work_words`) serves the table and the summary.
for (const line of ['표를 만들어 이메일로 보내줘', '매출 그래프를 슬랙에 올려 줘', '이 표를 고쳐 줘', '표를 파일로 저장해 줘', '이 표를 문서에 넣어 줘', 'Make a table and email it to Kim', 'Upload the charts', '사이트를 요약해서 텔레그램으로 보내 줘']) {
  test(`still work: ${line}`, async () => {
    expect((await draftDoneWhen(line, { policy, world: noFolderWorld(), llm: async () => answer })).kind).toBe('goal');
  });
}
for (const line of ['자동차 판매 표를 보여 줘', 'A table of happy customers, please', '이 내용을 표로 바꿔 줘', 'Summarize this email']) {
  test(`not work: ${line}`, async () => {
    expect((await draftDoneWhen(line, { policy, world: noFolderWorld(), llm: async () => answer })).kind).toBe('chat');
  });
}
