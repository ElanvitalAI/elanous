import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkedLine, GUEST_BOOK_WAITS, guestBookFile, guestBookKeep, guestBookWish, NO_WORDS, NOT_SHOWN, publicWords, REACH } from './guest-book.js';

test('only a plain wish for one line skips the planner', () => {
  for (const yes of ['방명록에 축하합니다 라고 남겨 줘', '방명록에 또 올게요 적어 주세요!', '방명록에 늘 건강하고 행복하세요! 라고 남겨 줘', '방명록에 3주년 축하해요 라고 남겨 줘', '방명록에 커피 맛있고 사람도 좋고 또 오고 싶다고 적어 줘', '참 좋았다고 방명록에 남겨 줘', '축하해요라고 방명록에 남겨줘', '방명록에 참 좋았다고 남겨 줘. 나는 민지야', '방명록에 축하해 라고 써 줘, 민지', 'Please write «lovely evening» in the guest book', GUEST_BOOK_WAITS]) expect([yes, guestBookWish(yes)]).toEqual([yes, true]);
  for (const no of ['방명록 요약해 줘', '방명록에 남긴 글로 감사 편지를 만들어 줘', '가게 문구 하나 지어 줘', '방명록 보여 줘', '보고서 작성하고 방명록에 축하해요 라고 남겨 줘', '방명록에 축하 인사 쓰고 사진도 올려 줘', '메일 보내 줘. 방명록에 축하해요 남겨 줘', '보고서 작성하고 축하해요 라고 방명록에 남겨 줘', '방명록에 고마워요 남기고 편지 써 줘', 'Send the report and write thank you in the guest book', '방명록에 축하 남겨 줘. 그리고 감사 포스터도 만들어 줘']) expect([no, guestBookWish(no)]).toEqual([no, false]);
});

test('words and name stand in the sentence, and nobody can be reached through them', () => {
  const ask = '방명록에 “늘  행복하세요!” 라고 남겨 줘. 저는 민지예요. 02 000 0000, me@home.kr';
  expect(checkedLine(ask, { verdict: 'yes', line: '늘 행복하세요!', guest: '민지' })).toMatchObject({ ok: true, shown: '늘 행복하세요! (민지)' });
  expect(checkedLine(ask, { verdict: 'yes', line: '늘 행복하세요', guest: '철수' })).toMatchObject({ ok: true, shown: '늘 행복하세요' });
  for (const line of ['늘 불행하세요', '02 000 0000', 'me@home.kr', '', '!!']) expect(checkedLine(ask, { verdict: 'yes', line })).toEqual({ ok: false, say: NOT_SHOWN });
  expect(checkedLine(ask, { verdict: 'no', line: '늘 행복하세요' })).toEqual({ ok: false, say: NOT_SHOWN });
  expect(checkedLine('방명록에 남겨 줘', { verdict: 'empty', line: '' })).toEqual({ ok: false, say: NO_WORDS });
});

test('a screen is told the words only after they passed', () => {
  const w = { text: '방명록에 비밀 남겨 줘', graphs: ['guest-book'], status: 'running', summary: '' };
  expect(publicWords(w)).toBe(GUEST_BOOK_WAITS);
  expect(publicWords({ ...w, status: 'planning', graphs: [] })).toBe(GUEST_BOOK_WAITS);
  expect(publicWords({ ...w, status: 'failed', summary: '비밀' })).toBe(GUEST_BOOK_WAITS);
  expect(publicWords({ ...w, status: 'done', summary: NOT_SHOWN })).toBe(GUEST_BOOK_WAITS);
  expect(publicWords({ ...w, status: 'done', summary: '비밀' })).toBe('비밀');
  expect(publicWords({ ...w, text: '포스터 만들어 줘', graphs: ['demo'] })).toBeNull();
  const poster = { ...w, text: '방명록 디자인 포스터 만들어 줘' };
  for (const graphs of [[], ['']]) expect(publicWords({ ...poster, status: 'planning', graphs })).toBe(GUEST_BOOK_WAITS);
  for (const status of ['running', 'done', 'failed']) expect(publicWords({ ...poster, status, graphs: ['demo'] })).toBeNull();
  expect(publicWords({ ...poster, status: 'running', graphs: ['demo', 'guest-book'] })).toBe(GUEST_BOOK_WAITS);
});

test('a line is kept once, as text and never as a tag', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-book-'));
  try {
    const step = (runId: string, line: string) => guestBookKeep({ graphId: 'guest-book', runId, nodeId: 'keep', stateRoot: root, input: {}, graphInput: { ask: `방명록에 ${line} 남겨 줘` }, outputs: { read: { verdict: 'yes', line } } });
    await step('a', '<b>축하</b>'); await step('a', '<b>축하</b>'); await step('b', '또 올게요');
    const page = readFileSync(guestBookFile(root), 'utf8');
    expect(page.match(/<p /gu)).toHaveLength(2);
    expect(page).toContain('&lt;b&gt;축하&lt;/b&gt;');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a short number stays; whatever reaches a person does not', () => {
  for (const kind of ['3주년 축하해요', '앞으로 10년도 함께해요', '12월에 또 올게요']) expect([kind, REACH.test(kind)]).toEqual([kind, false]);
  for (const reach of ['010 0000 0000', 'min@a.example', 'www.a.example', '서울시 가나구 다라로 12', '3동 201호', '@somebody']) expect([reach, REACH.test(reach)]).toEqual([reach, true]);
});
