import { expect, test } from 'bun:test';
import { askModel, INTERNET_AWAY, NO_ANSWER, plainWhy, type Stream } from './ask-model.js';
import { createInternet } from './internet.js';

const answers = (f: (opts: Record<string, unknown>) => Promise<string>): Stream => ((_m: unknown, _c: unknown, opts: Record<string, unknown>) => f(opts)) as unknown as Stream;
const here = async (): Promise<boolean> => false;

test('no model answers: the request says so in a sentence, not «JSON Parse error»', async () => {
  await expect(askModel('x', 'best', 'low', answers(async () => '[LLM PROVIDER BLOCKED] fallback candidates exhausted\n- openai-codex: stream idle timeout after 90000ms'), here)).rejects.toThrow(NO_ANSWER);
  // The same news may also come as an error instead of a text.
  await expect(askModel('x', 'best', 'low', answers(async () => { throw new Error('[LLM PROVIDER BLOCKED] fallback candidates exhausted\n- openai-codex: stream idle timeout after 20000ms'); }), here)).rejects.toThrow(NO_ANSWER);
  await expect(askModel('x', 'best', 'low', answers(async () => { throw Object.assign(new TypeError('Was there a typo in the url or port?'), { code: 'ENETUNREACH' }); }), async () => true)).rejects.toThrow(INTERNET_AWAY);
});

test('an answer that is cut in the middle: with the internet away it says that, else it keeps its own words', async () => {
  const cut = (async (_m: unknown, tell: (part: string, whole: string) => void) => { tell('yes', 'yes'); throw new Error('stream closed'); }) as unknown as Stream, heard: string[] = [];
  await expect(askModel('x', 'better', 'minimal', cut, async () => true, (w) => heard.push(w))).rejects.toThrow(INTERNET_AWAY); expect(heard).toEqual(['yes']);
  await expect(askModel('x', 'better', 'minimal', cut, here)).rejects.toThrow('stream closed');
});

test('another failure keeps its own words, and an answer that only speaks of a provider is an answer', async () => {
  await expect(askModel('x', 'best', undefined, answers(async () => { throw new Error('LLM spend guard stop: day'); }))).rejects.toThrow('spend guard');
  expect(await askModel('x', 'best', undefined, answers(async () => 'The [LLM PROVIDER BLOCKED] note'))).toContain('note');
});

test('only somebody in front of a device waits a short time', async () => {
  const seen: Record<string, unknown>[] = [], ask = answers(async (o) => { seen.push(o); return 'ok'; });
  await askModel('x', 'better', 'low', ask); await askModel('x', 'better', undefined, ask);
  expect(seen[0]).toMatchObject({ reasoningEffort: 'low', streamIdleTimeoutMs: 20_000 }); expect(seen[1]).not.toHaveProperty('streamIdleTimeoutMs'); expect(seen[1]).not.toHaveProperty('reasoningEffort');
});

test('the internet: away when nobody replies, back by itself, one look for all who ask', async () => {
  let up = false, looks = 0; const net = createInternet({ reach: async () => { looks++; return up; }, againMs: 5 });
  expect(net.away()).toBe(false); expect(await Promise.all([net.isAway(), net.isAway()])).toEqual([true, true]); expect(looks).toBe(1); expect(net.away()).toBe(true);
  up = true; for (let i = 0; i < 400 && net.away(); i++) await Bun.sleep(5);
  expect(net.away()).toBe(false); const after = looks; await Bun.sleep(30); expect(looks).toBe(after); // nobody is asked while it is here
});

test('only our own two sentences are a reason for every screen', () => {
  expect(plainWhy(`COO: ${INTERNET_AWAY}`)).toBe(INTERNET_AWAY); expect(plainWhy('김하나 님의 견적을 열지 못했습니다')).toBeUndefined();
});
