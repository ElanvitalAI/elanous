import { expect, test } from 'bun:test';
import { draftDoneWhen, noFolderWorld } from './entry-draft.js';
import { loadCopilotPolicy } from './goal.js';
import { parseDaemonPromptBody } from '../boot/daemon-prompt-request.js';

const policy = loadCopilotPolicy();
const answer = JSON.stringify({ deliverable: 'x', doneWhen: [{ kind: 'file', path: 'x.txt', contains: 'x' }], questions: [] });
async function draft(line: string) {
  let calls = 0;
  const result = await draftDoneWhen(line, { policy, world: noFolderWorld(), llm: async () => { calls++; return answer; } });
  return { result, calls };
}

for (const line of [
    '카페 홈페이지 만들어 줘', '우리 회사 소개 홈페이지 한 장 만들어 줘', '포스터 한 장 만들어 줘', '이 사진으로 3D 만들어 줘',
    '홈페이지 만들어 줘', '한 줄로 소개하는 페이지 만들어 줘', '안녕하세요, 홈페이지 만들어 줘', '꽃집 랜딩 페이지 만들어 주세요',
    '행사 전단지 하나 제작해 줘', '생일 카드 만들어 줘', '고양이 이미지 생성해 줘', '이 사진으로 그림 그려 줘',
    '레스토랑 웹사이트 만들어 줘', 'Make me a home page.', 'Hello! Build a landing page', 'Create a poster for a cafe',
    'Make a leaflet', 'Create a page', 'Generate an image of a cat', 'Create a 3D model from this photo', 'Design a card for a birthday',
  ]) test(`one result starts in chat: ${line}`, async () => {
  const { result, calls } = await draft(line);
  expect([result, calls]).toEqual([{ kind: 'chat', why: 'one thing to make' }, 0]);
});

for (const line of [
    '홈페이지 만들고 배포해 줘', '동네 빵집 홈페이지 두 개 만들어 줘', '동네 빵집 홈페이지 두 개 만들어서 각각 배포해 줘', 'https://example.com 처럼 우리 가게 웹사이트를 두 개 만들어 줘', 'Create and print a poster', '홈페이지 만들어 파일로 저장해 줘', '홈페이지와 포스터 만들어 줘', 'Make a poster and a leaflet', '디자인 열고 포스터 만들어 줘', 'Create a poster and print it', '1) 포스터 만들고 2) 보내 줘', '포스터 다섯 장 만들어 줘', '포스터 3장 만들어 줘',
    '페이지 만들고 코드 테스트해 줘', '홈페이지 코드 고쳐 만들어 줘', '포스터 만들어서 보내 줘',
    '카드 만들고 결제해 줘', '포스터 제작 비용 계산해 줘', 'Make a poster and then publish it', 'Create two posters',
    '3D 게임 만들어 줘', 'Build a page and deploy it', 'Make a page every week', 'Create a card and pay', 'Make a page ' + 'x'.repeat(80),
  ]) test(`larger order stays a goal: ${line}`, async () => {
  const { result, calls } = await draft(line);
  expect([result.kind, calls]).toEqual(['goal', 1]);
});


test('a weekly poster goes to the chat, which holds the schedule tool', async () => {
  const { result, calls } = await draft('매주 포스터 만들어 줘');
  expect([result.kind, calls]).toEqual(['chat', 0]);
  expect(result).not.toHaveProperty('why', 'one thing to make');
});

test('the ordinary page chat turn receives the existing page drawing instruction', () => {
  const parsed = parseDaemonPromptBody({ userText: '카페 홈페이지 만들어 줘', chatWidgets: true } as never, undefined);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error('prompt rejected');
  expect(parsed.value.effectiveSystemPrompt).toContain('ONE fenced ```html-page block');
  expect(parsed.value.effectiveSystemPrompt).toContain('The chat draws the page itself');
});
