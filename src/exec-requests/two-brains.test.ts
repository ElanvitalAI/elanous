import { expect, test } from 'bun:test';
import { allBut, secondBrains } from '../llm/words-only.js';
import { askForGuest, GUEST_NO_ANSWER, whoAnswersGuests, type GuestRoad, type Stream } from './ask-model.js';
import { firstToSpeak, SECOND_AFTER_MS, SILENT_AFTER_MS, type Brain } from './two-brains.js';

const after = (ms: number, signal: AbortSignal) => new Promise<void>((go, no) => { const t = setTimeout(go, ms); signal.addEventListener('abort', () => { clearTimeout(t); no(new Error('stopped')); }); });
const brain = (ms: number, text: string, log: string[], name: string, breaks = false): Brain => ({ ask: async (tell, signal) => {
  log.push(name); signal.addEventListener('abort', () => log.push(`${name} stopped`));
  await after(ms, signal); tell(text.slice(0, 2)); await after(5, signal); if (breaks) throw new Error(`${name} broke`); tell(text); return text;
} });
const late = async () => new Error('late'), wait = { second: 40, silent: 160 }; // not-policy: short times for a test

test('a quick brain is alone; a silent one gets a second beside it, the first that speaks is heard and the other is stopped', async () => {
  let log: string[] = [], heard: string[] = [];
  expect(await firstToSpeak(brain(1, 'one', log, 'a'), () => brain(1, 'two', log, 'b'), late, (w) => heard.push(w), wait)).toBe('one');
  await Bun.sleep(60); expect(log).toEqual(['a', 'a stopped']); expect(heard).toEqual(['on', 'one']);
  log = []; heard = [];
  expect(await firstToSpeak(brain(500, 'one', log, 'a'), () => brain(1, 'two', log, 'b'), late, (w) => heard.push(w), wait)).toBe('two');
  expect(log.slice(0, 3)).toEqual(['a', 'b', 'a stopped']); expect(heard).toEqual(['tw', 'two']);
  log = []; // the first may still win after the second was asked
  expect(await firstToSpeak(brain(60, 'one', log, 'a'), () => brain(100, 'two', log, 'b'), late, undefined, wait)).toBe('one'); expect(log).toContain('b stopped');
});

test('a brain that refuses or breaks off gives its place at once, and nobody is told anything before the end of the wait', async () => {
  const no: Brain = { ask: async () => { throw new Error('refused'); } }, log: string[] = [], began = Date.now();
  expect(await firstToSpeak(no, () => brain(1, 'two', log, 'b'), late, undefined, { second: 5_000, silent: 9_000 })).toBe('two'); expect(Date.now() - began).toBeLessThan(2_000);
  expect(await firstToSpeak(brain(1, 'one', log, 'a', true), () => brain(1, 'two', log, 'b'), late, undefined, { second: 5_000, silent: 9_000 })).toBe('two');
  // What the broken one had written is taken back before the other begins; one that was stopped before it spoke is asked anew.
  const heard: string[] = [], slow: Brain = { ask: async (tell, signal) => { await after(60, signal); tell('half'); await after(30, signal); throw new Error('broke'); } }; let asked = 0;
  expect(await firstToSpeak(slow, () => { asked += 1; return brain(asked === 1 ? 300 : 1, 'new', log, 'b'); }, late, (w) => heard.push(w), { second: 20, silent: 900 })).toBe('new'); expect(asked).toBe(2); expect(heard).toEqual(['half', '', 'ne', 'new']);
  await expect(firstToSpeak(no, () => undefined, late, undefined, wait)).rejects.toThrow('refused');
  const start = Date.now(); await expect(firstToSpeak(brain(900, 'one', log, 'a'), () => brain(900, 'two', log, 'b'), late, undefined, wait)).rejects.toThrow('late'); expect(Date.now() - start).toBeGreaterThanOrEqual(155);
  expect([SECOND_AFTER_MS, SILENT_AFTER_MS]).toEqual([6_000, 25_000]);
});

test('never two of one company, and a pinned brain does not wander off', () => {
  expect(secondBrains('openai-codex')).toEqual(['grok']); expect(secondBrains('hq-proxy')).toEqual(['grok']); expect(secondBrains('grok')).toEqual(['openai-codex']);
  expect(allBut('grok')).toContain('openrouter'); expect(allBut('grok')).not.toContain('grok');
});

test('on the road of a guest: the same words go to the second, on a login only, and the screen hears a kind line when both are silent', async () => {
  const seen: { text: string; provider?: string; subscriptionOnly?: boolean; wordsOnly?: boolean; skip?: readonly string[] }[] = [];
  const stream = (async (messages: { content: string }[], tell: (part: string, whole: string) => void, o: { provider?: { name: string }; signal: AbortSignal; subscriptionOnly?: boolean; wordsOnly?: boolean; skipProviders?: string[]; onResolvedProvider?: (n: string, m: string) => void }) => {
    seen.push({ text: messages[0]!.content, provider: o.provider?.name, subscriptionOnly: o.subscriptionOnly, wordsOnly: o.wordsOnly, skip: o.skipProviders }); o.onResolvedProvider?.(o.provider?.name ?? 'openai-codex', 'm');
    await after(o.provider ? 1 : 900, o.signal); tell('hi', 'hi'); return 'hi';
  }) as unknown as Stream;
  const road: GuestRoad = { stream, second: async (first) => first === 'openai-codex' ? 'grok' : undefined, wait };
  expect(await askForGuest('words', 'better', 'low', undefined, road)).toBe('hi');
  expect(seen.map((s) => [s.text, s.provider, s.subscriptionOnly, s.wordsOnly])).toEqual([['words', undefined, true, true], ['words', 'grok', true, true]]);
  expect(seen[0]!.skip).toContain('grok'); expect(seen[1]!.skip).toContain('openrouter');
  // Before the evening each is asked by itself: the first is silent here, and the second does not cover it.
  expect(await whoAnswersGuests(road)).toEqual({ answer: '', brain: 'openai-codex', behind: 'grok', behindAnswer: 'hi' });
  const shut = (async (_m: unknown, tell: (part: string, whole: string) => void, o: { provider?: { name: string }; onResolvedProvider?: (n: string, m: string) => void }) => { o.onResolvedProvider?.(o.provider?.name ?? 'openai-codex', 'm'); if (o.provider) throw new Error('401'); tell('hi', 'hi'); return 'hi'; }) as unknown as Stream;
  expect(await whoAnswersGuests({ ...road, stream: shut })).toEqual({ answer: 'hi', brain: 'openai-codex', behind: 'grok', behindAnswer: '' });
  await expect(askForGuest('words', 'better', 'low', undefined, { ...road, second: async () => undefined })).rejects.toThrow(GUEST_NO_ANSWER);
});
