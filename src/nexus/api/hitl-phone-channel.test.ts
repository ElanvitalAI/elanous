import { expect, spyOn, test } from 'bun:test';
import { requestConfirmation } from '../../hitl/confirm.js';
import { requestQuestion } from '../../hitl/question.js';
import { createAppPhoneConfirmChannel, createAppPhoneQuestionChannel, type AppPhoneTransport } from './hitl-phone-channel.js';

function delayedTransport() {
  const open: Array<() => void> = [];
  const delivered = new Set<string>();
  const withdrawn: string[] = [];
  const transport: AppPhoneTransport = {
    available: () => true,
    ring: prompt => new Promise<void>(resolve => open.push(() => { delivered.add(prompt.requestId); resolve(); })),
    awaitConfirmation: () => new Promise(() => {}),
    awaitQuestion: () => new Promise(() => {}),
    withdraw: id => { withdrawn.push(id); delivered.delete(id); },
  };
  return { transport, open, delivered, withdrawn };
}

test('a longer channel wait is retained when a phone is also available', async () => {
  const timers = spyOn(globalThis, 'setTimeout');
  try {
    const phone = createAppPhoneConfirmChannel({
      available: () => true, ring: () => {}, awaitConfirmation: async () => ({ answer: true }),
      awaitQuestion: async () => null, withdraw: () => {},
    });
    // source: #63894 — a second channel needs longer than the phone default.
    const slow = { name: 'slow', waitsMs: () => 3_600_000, request: async () => true, cancel: () => {} };
    await requestConfirmation({ prompt: 'Proceed?', channels: [phone, slow] });
    expect(Math.max(...timers.mock.calls.map(([, ms]) => Number(ms ?? 0)))).toBe(3_600_000);
  } finally { timers.mockRestore(); }
});

test('phone authentication tokens are consumed once and withdrawn tokens cannot be reused', async () => {
  const transport: AppPhoneTransport = {
    available: () => true, ring: () => {},
    awaitConfirmation: async () => ({ answer: true, authToken: 'finger' }),
    awaitQuestion: async () => null, withdraw: () => {},
  };
  const phone = createAppPhoneConfirmChannel(transport);
  const req = { requestId: 'auth', prompt: 'Approve?' };
  expect(await phone.request(req)).toBe(true);
  expect(phone.authToken!(req)).toBe('finger');
  expect(phone.authToken!(req)).toBeNull();
  expect(await phone.request(req)).toBe(true);
  await phone.cancel(undefined, 'auth');
  expect(phone.authToken!(req)).toBeNull();
});

test('late phone delivery is withdrawn after another confirmation wins', async () => {
  const fake = delayedTransport();
  const phone = createAppPhoneConfirmChannel(fake.transport);
  const result = await requestConfirmation({ requestId: 'confirm', prompt: 'Proceed?', channels: [phone, {
    name: 'telegram', request: async () => false, cancel: () => {},
  }] });
  expect(result.channel).toBe('telegram');
  expect(fake.withdrawn).toEqual(['confirm']);
  fake.open[0]!();
  await Promise.resolve();
  await Promise.resolve();
  expect(fake.delivered.size).toBe(0);
  expect(fake.withdrawn).toEqual(['confirm', 'confirm']);
});

test('late delivery is withdrawn independently for concurrent question requests', async () => {
  const fake = delayedTransport();
  const phone = createAppPhoneQuestionChannel(fake.transport);
  const ask = (id: string) => requestQuestion({ requestId: id, request: { questions: [{ question: 'Choose?', options: [{ label: 'A' }] }] } as never,
    channels: [phone, { name: 'pwa', ask: async () => ({ answers: { choice: 'A' } }), cancel: () => {} }] });
  const [a, b] = await Promise.all([ask('first'), ask('second')]);
  expect([a.channel, b.channel]).toEqual(['pwa', 'pwa']);
  expect(fake.withdrawn).toEqual(['first', 'second']);
  fake.open[1]!(); fake.open[0]!();
  await Promise.resolve(); await Promise.resolve();
  expect(fake.delivered.size).toBe(0);
  expect(fake.withdrawn).toEqual(['first', 'second', 'second', 'first']);
});
