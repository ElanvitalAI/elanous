import { afterEach, expect, test } from 'bun:test';
import { registerDefaultConfirmChannels, type ConfirmRequest } from '../hitl/confirm.js';
import { registerDefaultQuestionChannels } from '../hitl/question.js';
import type { AskUserQuestionRequest } from '../ask-user-question/types.js';
import { askOwnerRuntime } from './ask-owner-runtime.js';

afterEach(() => { registerDefaultConfirmChannels([]); registerDefaultQuestionChannels([]); });
const ask = (args: Record<string, unknown>, signal?: AbortSignal) => askOwnerRuntime.run(args, { surface: 'mcp', ...(signal ? { signal } : {}) });

test('a yes or no, and what is not said to be reversible is not', async () => {
  const seen: ConfirmRequest[] = [];
  registerDefaultConfirmChannels([{ name: 'phone', request: async (one) => { seen.push(one); return one.reversible === true; }, cancel() {} }]);
  expect(await ask({ question: ' Delete it? ', detail: '/a/b' })).toEqual({ output: 'no', answer: 'no', by: 'phone' });
  expect((await ask({ question: 'Light on?', reversible: true })).answer).toBe('yes');
  expect(seen.map((one) => [one.prompt, one.detail, one.reversible])).toEqual([['Delete it?', '/a/b', false], ['Light on?', undefined, true]]);
});

test('several answers: the picked label comes back, and nobody answering is no answer', async () => {
  const seen: AskUserQuestionRequest[] = [];
  registerDefaultQuestionChannels([{ name: 'phone', ask: async (one) => { seen.push(one); return { answers: { answer: 'B' }, answeredBy: 'human' }; }, cancel() {} }]);
  expect((await ask({ question: 'Which?', options: [{ label: 'A' }, { label: 'B', description: 'the second' }] })).answer).toBe('B');
  expect(seen[0]!.questions[0]!.impact).toBeUndefined();
  expect((await ask({ question: 'Which?', reversible: true, options: [{ label: 'A' }, { label: 'B' }] })).answer).toBe('B'); expect(seen[1]!.questions[0]!.impact).toBe('low');
  expect(await ask({ question: 'Nobody there?' })).toEqual({ output: 'nobody answered', answer: null, by: 'all-failed' });
});

test('a stopped program takes its question from every place at once, by its own name, and a late yes is no answer', async () => {
  for (const options of [undefined, [{ label: 'A' }, { label: 'B' }]]) {
    const over: string[] = [], stop = new AbortController(); let name: string | undefined, late: (v: never) => void = () => {};
    const one = (place: 'phone' | 'pwa' | 'telegram') => ({ name: place, request: (req: ConfirmRequest) => { name = req.requestId; return new Promise<never>((resolve) => { late = resolve; }); }, ask: (req: AskUserQuestionRequest) => { name = req.requestId; return new Promise<never>((resolve) => { late = resolve; }); } });
    const byId = (place: 'phone' | 'pwa' | 'telegram') => (id?: string) => { over.push(`${place} ${id === name}`); };
    registerDefaultConfirmChannels((['phone', 'pwa', 'telegram'] as const).map((place) => ({ ...one(place), cancel: (_how: unknown, id?: string) => byId(place)(id) })));
    registerDefaultQuestionChannels((['phone', 'pwa'] as const).map((place) => ({ ...one(place), cancel: byId(place) })));
    const asked = ask({ question: 'Still there?', ...(options ? { options } : {}) }, stop.signal); await Bun.sleep(1); stop.abort(); late(true as never);
    expect((await asked).answer).toBeNull(); expect(over).toEqual((options ? ['phone', 'pwa'] : ['phone', 'pwa', 'telegram']).map((place) => `${place} true`));
  }
  const gone = new AbortController(); gone.abort(); let asked = 0; registerDefaultConfirmChannels([{ name: 'phone', request: async () => { asked += 1; return true; }, cancel() {} }]);
  expect((await ask({ question: 'Too late?' }, gone.signal)).answer).toBeNull(); expect(asked).toBe(0);
});

test('without minutes the place it arrives at says how long', async () => {
  const over: string[] = [];
  registerDefaultConfirmChannels([{ name: 'phone', waitsMs: () => { over.push('asked how long'); return undefined; }, request: async () => true, cancel() {} }]);
  await ask({ question: 'May I?' }); await ask({ question: 'May I?', minutes: 1 }); expect(over).toEqual(['asked how long']);
});

test('what cannot be asked is said', async () => {
  for (const args of [{}, { question: 'x', minutes: 0 }, { question: 'x', minutes: 61 }, { question: 'x', options: [{ label: 'A' }] }, { question: 'x', options: [{ label: 'A' }, { label: 'A' }] }, { question: 'x', options: 'A' }]) await expect(ask(args)).rejects.toThrow(); // source: #63770: one below and one above what may be asked for
});
