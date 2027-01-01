import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INTERNET_AWAY } from './ask-model.js';
import { guestToastWrite, readToast, TOAST_WAITS, toastWish } from './guest-toast.js';
import { onTheWall } from './on-the-wall.js';
import { toastFitsLanguage, toastLanguage } from './toast-languages.js';

test('a wish for a toast is told from other talk about one', () => {
  for (const yes of ['건배사 하나 지어 줘', '모두를 위한 건배사 하나 해 주세요', '건배할 때 할 말 하나만 더요', '건배사를 함께 써 줘. 나는 민지야', '건배사 부탁해요', '오늘 처음 만난 사람들을 위한 건배사 하나 해 줘', 'Make a toast for tonight', '乾杯の挨拶をお願いします', '请写一段祝酒词', TOAST_WAITS]) expect([yes, toastWish(yes)]).toEqual([yes, true]);
  for (const no of ['건배사 책 추천해 줘', '건배사가 뭐야', '지난번 건배사 찾아 줘', '토스트 구워 줘', '건배사 모음을 조사해 줘', '메일 쓰고 건배사 하나 해 줘', '건배사 쓰고 편지 써 줘', '발표 자료 정리하고 건배사 지어 줘', '메일 써 줘. 건배사도 하나 해 줘', 'Make a toast for tonight and send an email']) expect([no, toastWish(no)]).toEqual([no, false]);
});

const run = async (answer: (prompt: string, n: number) => Promise<string>, ask = '건배사 하나 지어 줘') => {
  const root = mkdtempSync(join(tmpdir(), 'guest-toast-')); let n = 0, now = 0, most = 0; const prompts: string[] = [];
  try {
    const result = await guestToastWrite(async (prompt) => { prompts.push(prompt); now += 1; most = Math.max(most, now); try { return await answer(prompt, ++n); } finally { now -= 1; } })({ graphId: 'guest-toast', runId: 'r1', nodeId: 'write', stateRoot: root, input: {}, graphInput: { ask }, outputs: {} });
    return { result, toast: readToast(root, 'r1'), most, prompts, wall: onTheWall({ text: ask, status: 'done', summary: '', seats: [{ graphId: 'guest-toast', runId: 'r1' }] }, { root }) };
  } finally { rmSync(root, { recursive: true, force: true }); }
};

test('twelve write at the same time, the last one has read them all, and the number is the number of those who wrote', async () => {
  const got = await run(async (prompt, n) => { await Bun.sleep(5); return prompt.includes('맺는 사람') ? '{"answer":"따뜻한 발걸음마다 잔을 들어요"}' : n === 3 ? 'no answer' : n === 5 ? '{"answer":"https://x.test"}' : `{"answer":"한 조각 ${n}"}`; });
  expect(got.result).toMatchObject({ ok: true, result: { text: '따뜻한 발걸음마다 잔을 들어요', voices: 10 } });
  expect(got.most).toBe(12); expect(got.prompts).toHaveLength(13); expect(got.prompts.at(-1)).toContain('한 조각 12');
  expect(got.wall).toMatchObject({ text: TOAST_WAITS, toast: { closing: '따뜻한 발걸음마다 잔을 들어요' } }); expect(got.wall!.toast!.voices).toHaveLength(10);
});

test('too few voices are no toast', async () => {
  const got = await run(async (prompt, n) => prompt.includes('맺는 사람') ? '{"answer":"잔을 들어요"}' : n < 3 ? `{"answer":"한 조각 ${n}"}` : '');
  expect(got.result.ok).toBe(false); expect(got.toast.closing).toBe('');
});

test('one who never answers does not keep a table with its glasses up', async () => {
  const got = await run((prompt, n) => prompt.includes('맺는 사람') ? Promise.resolve('{"answer":"잔을 들어요"}') : n === 2 ? new Promise(() => {}) : Promise.resolve(`{"answer":"한 조각 ${n}"}`));
  expect(got.result).toMatchObject({ ok: true, result: { voices: 11 } });
}, 15_000); // shorter than the longest wait for one member

test('the internet away: the toast says that', async () => {
  const got = await run(async () => { throw new Error(INTERNET_AWAY); });
  expect(got.result).toMatchObject({ ok: false, error: INTERNET_AWAY });
});

test('an English toast request uses English prompts, English length limits, and drops wrong-language answers', async () => {
  expect(toastWish('Please make a toast')).toBe(true);
  const closing = 'Here is to warm footsteps and laughter filling the room tonight, let us raise a glass together';
  const got = await run(async (prompt, n) => {
    await Bun.sleep(5);
    if (prompt.includes('closes the toast')) return JSON.stringify({ answer: closing });
    if (n === 2) return JSON.stringify({ answer: '한국어 한 조각' }); // wrong language: not counted
    return JSON.stringify({ answer: `warm footsteps number ${n}` }); // >18 chars, fits English limit
  }, 'Please make a toast');
  expect(got.result).toMatchObject({ ok: true, result: { text: closing, voices: 11 } });
  expect(got.prompts).toHaveLength(13);
  for (const prompt of got.prompts) expect(/[가-힣]/u.test(prompt)).toBe(false);
  expect(got.toast.voices).toHaveLength(11);
  for (const line of got.toast.voices) expect(/[가-힣]/u.test(line)).toBe(false);
  expect(/[가-힣]/u.test(got.toast.closing)).toBe(false);
});

test('Korean toast requests keep the exact Korean task and closing prompts and drop English-only answers', async () => {
  const got = await run(async (prompt, n) => {
    if (prompt.includes('모두의 조각을 읽고 맺는 사람')) return JSON.stringify({ answer: '함께 웃으며 잔을 듭니다' });
    if (n === 1) return JSON.stringify({ answer: 'english only line' });
    return JSON.stringify({ answer: `한 조각 ${n}` });
  }, '건배사 하나 지어 줘');
  expect(got.result).toMatchObject({ ok: true, result: { voices: 11 } });
  expect(got.prompts[0]).toContain('여럿이 함께 쓰는 건배사에 보탤 한 조각.');
  expect(got.prompts[0]).toContain('답은 JSON 하나:');
  expect(got.prompts.at(-1)).toContain('모두의 조각을 읽고 맺는 사람.');
});

test('Japanese and Chinese toast requests get their own language and reject other languages', async () => {
  expect(toastLanguage('乾杯の挨拶をお願いします')).toBe('ja');
  expect(toastLanguage('请写一段祝酒词')).toBe('zh');
  expect(toastFitsLanguage('ドアの向こうの笑顔', 'ja')).toBe(true);
  expect(toastFitsLanguage('한국어', 'ja')).toBe(false);
  expect(toastFitsLanguage('门外的笑声', 'zh')).toBe(true);
  expect(toastFitsLanguage('かな', 'zh')).toBe(false);

  const ja = await run(async (prompt, n) => {
    if (prompt.includes('締めくくる人')) return JSON.stringify({ answer: 'みんなの笑顔にグラスを掲げましょう' });
    if (n === 1) return JSON.stringify({ answer: '한국어' });
    return JSON.stringify({ answer: `温かい笑顔 ${n}` });
  }, '乾杯の挨拶をお願いします');
  expect(ja.result).toMatchObject({ ok: true, result: { voices: 11 } });
  expect(ja.prompts[0]).toContain('みんなで書く乾杯の挨拶に添える一言');

  const zh = await run(async (prompt, n) => {
    if (prompt.includes('作结的人')) return JSON.stringify({ answer: '为温暖的笑声一起举杯' });
    if (n === 1) return JSON.stringify({ answer: 'ひらがな' });
    return JSON.stringify({ answer: `温暖的笑声${n}` });
  }, '请写一段祝酒词');
  expect(zh.result).toMatchObject({ ok: true, result: { voices: 11 } });
  expect(zh.prompts[0]).toContain('为众人合写的祝酒词添上一句');
});

test('no AI writes one: the toast written beforehand comes in the language of the guest and says what it is', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-toast-'));
  try {
    for (const [ask, said] of [['건배사 하나 지어 줘', '미리 써 둔 한국어'], ['Make a toast for tonight', 'written beforehand'], ['乾杯の挨拶をお願いします', '前もって'], ['请写一段祝酒词', '事先写好']] as const) {
      const got = await guestToastWrite(async () => '', () => '미리 써 둔 한국어')({ graphId: 'guest-toast', runId: 'p1', nodeId: 'write', stateRoot: root, input: {}, graphInput: { ask }, outputs: {} });
      const text = (got.result as { text: string }).text; expect(got.ok).toBe(true); expect([ask, text.includes(said)]).toEqual([ask, true]); expect(toastFitsLanguage(text, toastLanguage(ask))).toBe(true); expect(readToast(root, 'p1').closing).toBe(text);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
