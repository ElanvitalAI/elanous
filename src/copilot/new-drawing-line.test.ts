import { expect, test } from 'bun:test';
import { asksNewDrawing, draftDoneWhen, noFolderWorld } from './entry-draft.js';
import { loadCopilotPolicy } from './goal.js';
import { newDrawingGuide } from '../design/new-drawing-guide.js';

const policy = loadCopilotPolicy();

test('a line that asks for a new drawing of a screen goes to the chat, and no brain is asked for a card', async () => {
  for (const line of ['디자인으로 요가 스튜디오 휴대폰 첫 화면 시안을 하나만 그려 줘', '동네 빵집 주문 화면 그려 줘', '요가 앱 첫 화면을 그려 줘', '빵집 앱 로그인 와이어프레임 만들어줘', 'Draw a mockup of a booking app for a salon', 'design a wireframe for the login']) {
    expect(asksNewDrawing(line, policy)).toBe(true);
    expect(await draftDoneWhen(line, { policy, world: noFolderWorld(), llm: async () => { throw new Error('no brain'); } })).toEqual({ kind: 'chat', why: 'a new drawing' });
  }
});

test('the product itself, a file, a repeated job and a question about a draft stay as they were', () => {
  for (const line of ['시안대로 코드를 구현해서 배포해 줘', '동네 빵집 주문 화면 만들어 줘', '화면 그려서 코드로 구현해 줘', '매주 월요일 시안 하나씩 만들어 줘', '이 시안 어때?', '회의록을 만들어 줘', 'build the app from this mockup', 'make a report about our redesign']) expect(asksNewDrawing(line, policy)).toBe(false);
});

test('a drawing that is to land in the code store is work: the brain is asked for its card', async () => {
  for (const line of ['시안 만들어서 PR 올려 줘', '로그인 시안 만들어서 PR에 붙여 줘', '목업 그려서 깃허브에 커밋해 줘', '와이어프레임 만들어서 저장소 브랜치에 넣어 줘', 'make a mockup and open a PR', 'draw a wireframe and commit it to the repo']) {
    expect(asksNewDrawing(line, policy)).toBe(false);
    let asked = 0;
    const got = await draftDoneWhen(line, { policy, world: noFolderWorld(), llm: async () => { asked += 1; throw new Error('played brain'); } }).catch((error: unknown) => ({ kind: 'asked', why: String(error) }));
    expect(asked, `${line}: ${JSON.stringify(got)}`).toBeGreaterThan(0);
  }
  expect(asksNewDrawing('draw a mockup of a prototype', policy)).toBe(true); // «pr» stands alone
});

test('the chat is told which tool draws, and only for such a line', () => {
  expect(newDrawingGuide('디자인으로 요가 앱 첫 화면을 그려 줘')).toContain('design_change');
  expect(newDrawingGuide('동네 카페 홈페이지 만들어 줘')).toBeNull();
  expect(newDrawingGuide('미용실 홈페이지 만들어 줘. 고른 시안: «담백한 샌드» (모래, 나란히, 미용실)')).toBeNull();
  expect(newDrawingGuide('Make the hair salon website. Picked draft: «Plain sand» (Sand, Side by side, Salon)')).toBeNull();
});
