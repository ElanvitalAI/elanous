import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { canDoFile } from '../device-door/can-do.js';
import { checkedGuestWords, guestWordsCheck, guestWordsWish } from './guest-words.js';
import { NOT_SHOWN } from './guest-book.js';
import { plainWish } from './plain-wishes.js';

let root = '', plainDay = '';
beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'guest-words-')); plainDay = join(root, 'plain'); mkdirSync(plainDay); mkdirSync(dirname(canDoFile(root)), { recursive: true }); writeFileSync(canDoFile(root), JSON.stringify({ guests: true }), { mode: 0o600 }); });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const graph = (text: string): string | undefined => { const got = plainWish(text, { from: 'device', root }, () => true); return got && 'graphId' in got.wish ? got.wish.graphId : undefined; };

test('a greeting for the screen is known at once, also in English', () => {
  for (const text of ['우리 딸에게 축하 인사 하나 써 줘', '손님들께 환영 인사말 써 주세요', '민지 생일 축하말 지어 줘', '새해 덕담 한마디 해 주세요', '엄마에게 감사 인사를 적어 줘', 'Write a greeting for my friend', 'Please write a short welcome message for everybody'])
    expect([text, graph(text)]).toEqual([text, 'guest-words']);
});
test('other wishes keep their own way, and on an ordinary day nothing changes', () => {
  for (const [text, id] of [['방명록에 축하 인사 남겨 줘', 'guest-book'], ['건배사 하나 해 주세요', 'guest-toast'], ['축하 인사 를 영어로 옮겨 줘', 'guest-translation'], ['인사하는 곰 그려 줘', 'guest-drawing']] as const) expect([text, graph(text)]).toEqual([text, id]);
  for (const text of ['축하 카드 만들어 줘', '환영 문구 간판 써 줘', '엄마에게 감사 편지 써 줘', '인사말 써서 메일로 보내 줘', '커피 주문하고 인사말 써 줘', '인사가 좋네요', 'Write a birthday card', 'Send a greeting to my mother']) expect([text, guestWordsWish(text, { from: 'device', root })]).toEqual([text, false]);
  expect(guestWordsWish('축하 인사 하나 써 줘', { from: 'device', root: plainDay })).toBe(false); expect(guestWordsWish('축하 인사 하나 써 줘', { root })).toBe(false);
});
test('what may stand on the wall: the rule counts more than the AI', () => {
  expect(checkedGuestWords({ verdict: 'yes', text: '앞으로 꽃길만 걸으세요. 오늘도 우리 함께 웃어요.' })).toEqual({ outcome: 'done', text: '앞으로 꽃길만 걸으세요. 오늘도 우리 함께 웃어요.' });
  expect(checkedGuestWords({ verdict: 'ask', text: '늘 고마워요' }).outcome).toBe('ask');
  for (const text of ['', '010 1234 로 전화 주세요', '아무개 주식회사가 함께합니다', 'Follow @somebody', 'www.example.com', '가'.repeat(201)]) for (const verdict of ['yes', 'ask']) expect([text, checkedGuestWords({ verdict, text })]).toEqual([text, { outcome: 'no', text: '' }]); // source: guest-words.ts WORDS_MOST
  for (const verdict of ['no', 'maybe', undefined]) expect(checkedGuestWords({ verdict, text: '반가워요' }).outcome).toBe('no');
});
test('a street or a company stands nowhere, also without a number, and what only sounds like one is a greeting', () => {
  for (const text of ['강남구 테헤란로에서 만나요', '서울특별시에서 인사드려요', '마포구 연남동 우리 집으로 오세요', 'See you at Baker Street', 'Come to Park Ave. tonight', '재단법인 아무개가 함께합니다', '법인 아무개 드림', 'Greetings from Somebody Corporation', 'Made by Acme Company', 'Somebody Limited says hello'])
    for (const verdict of ['yes', 'ask']) expect([text, checkedGuestWords({ verdict, text }).outcome]).toEqual([text, 'no']);
  for (const text of ['친구 앞으로도 잘 부탁해', '앞으로 꽃길만 걸으세요', '다시 함께 걷는 길, 축하해요', '우리 식구 모두 새 길에서 웃어요', '마법인가 싶은 밤이에요', 'Thank you for your company tonight', 'May the road ahead be kind', 'Congratulations on your new apartment'])
    expect([text, checkedGuestWords({ verdict: 'yes', text }).outcome]).toEqual([text, 'done']);
});
test('a refusal keeps nothing of the words', async () => {
  const step = async (write: object) => guestWordsCheck({ outputs: { write } } as unknown as Parameters<typeof guestWordsCheck>[0]);
  expect(await step({ verdict: 'no', text: '못난이' })).toEqual({ ok: true, outcome: 'done', result: { summary: NOT_SHOWN } });
  expect(await step({ verdict: 'ask', text: '늘 고마워요' })).toEqual({ ok: true, outcome: 'ask', result: { text: '늘 고마워요', summary: '늘 고마워요' } });
});
