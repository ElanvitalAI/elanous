import { expect, test } from 'bun:test';
import { draftDoneWhen, noFolderWorld } from './entry-draft.js';
import { loadCopilotPolicy } from './goal.js';

const policy = loadCopilotPolicy();
const goal = JSON.stringify({ deliverable: 'x', doneWhen: [{ kind: 'file', path: 'hello.txt', contains: 'Hello' }], questions: [] });
const draft = async (line: string, answer = goal) => {
  const asked: string[] = [];
  const got = await draftDoneWhen(line, { policy, world: noFolderWorld(), llm: async (system) => { asked.push(system); return answer; } });
  return { kind: got.kind, why: got.kind === 'chat' ? got.why : '', asked };
};

test('a line one reply finishes is a chat line and costs no brain call', async () => {
  for (const line of ['안녕하세요', '안녕!', '안녕하세요, 엘라누스 :)', '고마워요~', 'Hi', 'Hello there!', 'Thank you.', 'Good morning, Elanous',
    '한 단어로 인사해 줘.', 'Say hello in one word.', '한국 수도를 한 문장으로 설명해 줘', 'Explain gravity in one sentence.',
    'Translate "save the file" into Korean.', '「파일을 저장해 주세요」 영어로 번역해 줘', '「좋은 아침입니다」 영어로 번역해 줘', 'Translate "See you tomorrow" into Korean.', '오늘 며칠이야?', 'What is the capital of France?']) {
    const got = await draft(line);
    expect([line, got.kind, got.asked.length]).toEqual([line, 'chat', 0]);
  }
});

test('work still becomes a goal card', async () => {
  for (const line of ['이 보고서 영어로 번역해 줘', 'Run the tests and summarize the results in one sentence.', 'Run the tests and tell me the result in one sentence.', '테스트 돌리고 결과를 한 줄로 알려 줘', 'Tidy the desk plan in one line', 'Translate this document into Korean.']) {
    const got = await draft(line);
    expect([line, got.kind, got.asked.length]).toEqual([line, 'goal', 1]);
  }
});

test('a line about a schedule is a chat line without asking the brain: the chat turn proposes it or asks when', async () => {
  for (const line of ['매주 월요일 9시에 정리해 줘', '매일 아침 정리해 줘', 'Every morning, summarize my mail in one sentence.']) {
    const got = await draft(line);
    expect([line, got.kind, got.why, got.asked.length]).toEqual([line, 'chat', 'a schedule', 0]);
  }
});

test('the brain may say that one reply is enough; it is told so only at the entry', async () => {
  for (const answer of ['{"reply": true}', '```json\n{ "reply": true }\n```']) {
    const got = await draft('재미있는 농담 하나 해 줘', answer);
    expect(got.kind).toBe('chat');
    expect(got.asked[0]).toContain('{"reply": true}');
  }
  expect((await draft('Tell me a joke', goal)).kind).toBe('goal');
});

test('a page that takes bookings or requests is a chat line without asking the brain: the chat holds the ready part', async () => {
  for (const line of ['예약도 받게 해 줘', '모임 신청 받는 페이지 만들어 줘', 'Make a page that takes sign-ups for our meetup']) {
    const got = await draft(line);
    expect([line, got.kind, got.asked.length]).toEqual([line, 'chat', 0]);
  }
  expect((await draft('신청 받은 명단을 파일로 정리해 줘')).kind).toBe('goal');
});
