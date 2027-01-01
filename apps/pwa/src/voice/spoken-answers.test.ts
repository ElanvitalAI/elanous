import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { answerSpoken, chatWasSpokenTo, noticeSentence, noticeSpoken, quietNow, rememberSpoken, setSpokenOn, spokenLine, stopSpeaking, takeSpoken, voiceFor } from './spoken-answers';

// ---- a computer with a voice, played by hand
type Said = { text: string; lang: string; voice: unknown; onstart?: () => void; onend?: () => void; onerror?: (e: { error: string }) => void };
const KO = { lang: 'ko-KR', localService: true }, EN = { lang: 'en-US', localService: true }, AWAY = { lang: 'ko-KR', localService: false };
const given: Said[] = [];
let voices: unknown[], front: boolean, locked: boolean | null | undefined, mic: boolean, looking: string | undefined, sound: boolean, cancels: number;
const store = new Map<string, string>(), win = new EventTarget();
const names = ['window', 'document', 'navigator', 'SpeechSynthesisUtterance', 'Element'] as const;
const before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const DONE = { url: '/app/chat/?session=s1', kind: 'task_done' }, lines = { title: '맡긴 일이 끝났어요', body: '매출 표' };
const pass = async (ms = 0): Promise<void> => { await new Promise((done) => setTimeout(done, ms)); };

beforeEach(() => {
  given.length = 0; store.clear(); voices = [EN, AWAY, KO]; front = true; locked = false; mic = false; looking = undefined; sound = true; cancels = 0;
  Object.assign(win, {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } },
    speechSynthesis: { getVoices: () => voices, speak: (said: Said) => { given.push(said); if (sound) said.onstart?.(); }, cancel: () => { cancels++; } },
    elanousNotice: { locked: async () => locked },
  });
  const set = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  set('window', win);
  set('navigator', { language: 'ko-KR' });
  set('document', { get visibilityState() { return front ? 'visible' : 'hidden'; }, hasFocus: () => front, documentElement: { dataset: { get elanousLooking() { return looking; } } }, querySelector: () => mic ? {} : null });
  set('Element', class {});
  set('SpeechSynthesisUtterance', class { constructor(readonly text: string) {} });
  quietNow(false);
});
afterEach(() => {
  stopSpeaking('test-over'); quietNow(undefined); setSystemTime();
  for (const [name, was] of before) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
});

test('one or two short sentences of a long answer, without its marks, table and code', () => {
  expect(spokenLine('## 매출\n\n가장 큰 값은 **3.5억 원**입니다. 부산 지점이에요. 자세한 것은 아래에 있어요.\n\n| 지점 | 값 |\n|---|---|')).toBe('가장 큰 값은 3.5억 원입니다. 부산 지점이에요.');
  expect(spokenLine('```csv\na,b\n```\n표를 만들었어요. [열기](https://x.test/a)')).toBe('표를 만들었어요. 열기');
  expect(spokenLine('Slack 알림은 on 으로 바꿨어요.')).toBe('Slack 알림은 on 으로 바꿨어요.');
  expect(spokenLine('```ts\ncode\n```')).toBeNull();
  expect(spokenLine('가'.repeat(400))).toBeNull();
});

test('what a room must not hear is not said, and nothing after it', () => {
  for (const line of ['인증번호는 482 입니다.', '비밀번호: hunter', 'Your verification code is 4821.', `${['010', '1234', '5678'].join('-')} 로 전화하세요.`, '계좌 110-222-333444 입니다.', 'kim@example.com 으로 보냈어요.', '번호는 482913 이에요.']) {
    expect(spokenLine(`${line} 그다음 말이에요.`)).toBeNull();
    expect(spokenLine(`찾았어요. ${line}`)).toBe('찾았어요.');
    expect(noticeSentence({ title: '끝났어요', body: line })).toBe('끝났어요.');
  }
  expect(spokenLine('마감은 2026-12-31 이에요.')).toBe('마감은 2026-12-31 이에요.');
});

test('only a message that was spoken is marked, once', () => {
  rememberSpoken(' 오늘 일정 알려 줘 ');
  expect(takeSpoken('다른 말')).toBe(false);
  expect(takeSpoken('오늘 일정 알려 줘')).toBe(true);
  expect(takeSpoken('오늘 일정 알려 줘')).toBe(false);
});

test('only a voice of this computer speaks, in the language of the words', async () => {
  expect(voiceFor('안녕 Slack', [EN, AWAY, KO])).toBe(KO);
  expect(voiceFor('Hello', [KO, EN])).toBe(EN);
  voices = [EN, AWAY];
  await answerSpoken('s1', { text: '됐어요.' }, Date.now());
  expect(given).toHaveLength(0);
});

test('two answers at once are said one after the other', async () => {
  await answerSpoken('s1', { text: '첫째예요.' }, Date.now()); await answerSpoken('s2', { text: 'The second one.' }, Date.now());
  expect(given.map((one) => one.text)).toEqual(['첫째예요.']);
  given[0]!.onend!();
  expect(given.map((one) => [one.text, one.lang])).toEqual([['첫째예요.', 'ko-KR'], ['The second one.', 'en-US']]);
});

test('a key stops the voice at once and drops what waits', async () => {
  await answerSpoken('s1', { text: '첫째예요.' }, Date.now()); await answerSpoken('s2', { text: '둘째예요.' }, Date.now());
  const began = performance.now();
  win.dispatchEvent(new Event('keydown'));
  expect(performance.now() - began).toBeLessThan(50);
  expect(cancels).toBe(1);
  given[0]!.onerror!({ error: 'canceled' });
  expect(given).toHaveLength(1);
});

test('while the person speaks an answer waits, also for «look at this»', async () => {
  mic = true;
  await answerSpoken('s1', { text: '됐어요.' }, Date.now());
  expect(given).toHaveLength(0);
  mic = false; looking = 'listening'; await pass(300);
  expect(given).toHaveLength(0);
  looking = undefined; await pass(300);
  expect(given).toHaveLength(1);
});

test('a computer without sound is given up and the next line still comes', async () => {
  sound = false;
  await answerSpoken('s1', { text: '첫째예요.' }, Date.now());
  sound = true;
  given[0]!.onerror!({ error: 'audio-hardware' });
  await answerSpoken('s1', { text: '둘째예요.' }, Date.now());
  expect(given.map((one) => one.text)).toEqual(['첫째예요.', '둘째예요.']);
});

test('an answer that failed or may not be heard says one plain line', async () => {
  for (const [answer, line] of [[null, '답을 끝내지 못했어요.'], [{ text: '반쯤', incomplete: true }, '답을 끝내지 못했어요.'], [{ text: '비밀번호: hunter' }, '답을 화면에 적어 두었어요.'],
    [{ text: '찾는 중이에요. 다 찾았어요.', finalTextStart: 9 }, '다 찾았어요.']] as const) {
    await answerSpoken('s1', answer, Date.now());
    expect(given.at(-1)!.text).toBe(line);
    given.at(-1)!.onend!();
  }
});

test('silent: switched off, quiet hours, before the door has answered, locked, behind another window', async () => {
  chatWasSpokenTo('s1', true);
  const both = async () => { await answerSpoken('s9', { text: '됐어요.' }, Date.now() - 6 * 60_000); await noticeSpoken(DONE, lines); };
  setSpokenOn(false); await both(); setSpokenOn(true);
  quietNow(true); await both();
  quietNow(undefined); await both(); quietNow(false);
  locked = true; await both(); locked = false;
  front = false; await answerSpoken('s9', { text: '됐어요.' }, Date.now());
  // Behind another window a computer that cannot tell whether it is locked stays silent.
  locked = null; await noticeSpoken(DONE, lines);
  expect(given).toHaveLength(0);
});

test('in the quiet hours a question just spoken is answered aloud; a late answer and a notice are not', async () => {
  chatWasSpokenTo('s1', true); quietNow(true);
  await answerSpoken('s1', { text: '너무 늦은 답이에요.' }, Date.now() - 6 * 60_000);
  await noticeSpoken(DONE, lines);
  expect(given).toHaveLength(0);
  locked = true; await answerSpoken('s1', { text: '잠겨 있어요.' }, Date.now()); locked = false;
  expect(given).toHaveLength(0);
  await answerSpoken('s1', { text: '지금 답이에요.' }, Date.now() - 60_000);
  expect(given.map((one) => one.text)).toEqual(['지금 답이에요.']);
});

test('work asked by voice says that it ended, behind another window too; typed work never does', async () => {
  front = false;
  await noticeSpoken(DONE, lines);
  expect(given).toHaveLength(0);
  chatWasSpokenTo('s1', true);
  await noticeSpoken(DONE, lines);
  expect(given.map((one) => one.text)).toEqual(['맡긴 일이 끝났어요. 매출 표']);
  given[0]!.onend!();
  chatWasSpokenTo('s1', false);
  await noticeSpoken(DONE, lines);
  expect(given).toHaveLength(1);
});

test('an answer that was heard is not told again by its notice', async () => {
  chatWasSpokenTo('s1', true);
  const at = Date.now(); setSystemTime(at);
  await answerSpoken('s1', { text: '됐어요.' }, Date.now()); given[0]!.onend!();
  const ready = { ...DONE, kind: 'answer_done' };
  await noticeSpoken(ready, lines);
  expect(given).toHaveLength(1);
  // Work that ends right after the answer is news.
  await noticeSpoken(DONE, lines); given[1]!.onend!();
  expect(given).toHaveLength(2);
  setSystemTime(at + 20_000);
  await noticeSpoken(ready, lines);
  expect(given).toHaveLength(3);
});
