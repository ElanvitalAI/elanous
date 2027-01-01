import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { requestConfirmation, type ConfirmChannel } from '../../hitl/confirm.js';
import { requestQuestion, type QuestionChannel } from '../../hitl/question.js';
import { createAppPhoneConfirmChannel, createAppPhoneQuestionChannel, PHONE_WAITS_MS } from './hitl-phone-channel.js';

const timers = spyOn(globalThis, 'setTimeout');
afterEach(() => { timers.mockClear(); });
afterAll(() => { timers.mockRestore(); });
const phone = (available: boolean) => ({ available: () => available, ring: () => {}, awaitConfirmation: async () => ({ answer: true }), awaitQuestion: async () => ({ answers: { a: 'one' } } as never), withdraw: () => {} });
const page: ConfirmChannel & QuestionChannel = { name: 'pwa', request: async () => true, ask: async () => ({ answers: { a: 'one' } } as never), cancel: async () => {} };
/** The longest wait that was set: the end of the question. */
const waited = () => Math.max(...timers.mock.calls.map(([, ms]) => Number(ms ?? 0)));
const question = (more: object = {}) => ({ request: { questions: [{ id: 'a', question: 'Which?', options: [{ label: 'one', description: '' }] }], ...more } as never });

test('a question that rings the phone of the owner waits ten minutes; one that does not is over as before', async () => {
  for (const [available, more, ms] of [[true, {}, PHONE_WAITS_MS], [false, {}, 120_000], [true, { agentKind: 'seat' }, 120_000]] as const) {
    timers.mockClear(); await requestConfirmation({ prompt: 'May I?', channels: [createAppPhoneConfirmChannel(phone(available)), page], ...more }); expect(waited()).toBe(ms === PHONE_WAITS_MS ? 1_800_000 : ms);
    timers.mockClear(); await requestQuestion({ ...question(more), channels: [createAppPhoneQuestionChannel(phone(available)), page] }); expect(waited()).toBe(ms);
  }
});

test('phone confirmation waits for the caller, capped at eight hours', async () => {
  const channels = [createAppPhoneConfirmChannel(phone(true)), page];
  for (const [phoneWaitMs, expected] of [[undefined, 1_800_000], [60_000, 60_000], [3_000_000, 3_000_000], [40_000_000, 28_800_000]] as const) {
    timers.mockClear();
    await requestConfirmation({ prompt: 'May I?', channels, phoneWaitMs });
    expect(waited()).toBe(expected);
  }
});

test('who says how long, and who goes on without an answer, keeps its own time', async () => {
  const channels = [createAppPhoneConfirmChannel(phone(true)), page];
  await requestConfirmation({ prompt: 'May I?', channels, timeoutMs: 30_000 }); expect(waited()).toBe(30_000); // source: #63823
  timers.mockClear(); await requestConfirmation({ prompt: 'May I?', channels, failOpen: true }); expect(waited()).toBe(8_000);
});
