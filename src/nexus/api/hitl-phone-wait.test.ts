import { afterEach, describe, expect, jest, test } from 'bun:test';
import { requestConfirmation, type ConfirmChannel } from '../../hitl/confirm.js';
import { createAppPhoneConfirmChannel, type AppPhoneTransport } from './hitl-phone-channel.js';

const never = (): Promise<never> => new Promise(() => {});
function phone(available = true) {
  let answer!: (value: { answer: boolean }) => void;
  const transport: AppPhoneTransport = {
    available: () => available, ring: () => {},
    awaitConfirmation: () => new Promise(resolve => { answer = resolve; }),
    awaitQuestion: never, withdraw: () => {},
  };
  return { channel: createAppPhoneConfirmChannel(transport), answer: () => answer({ answer: true }) };
}
const other: ConfirmChannel = { name: 'terminal', request: never, cancel: () => {} };
afterEach(() => jest.useRealTimers());

async function flush() { for (let i = 0; i < 8; i++) await Promise.resolve(); }

describe('phone confirmation wait', () => {
  test('a phone answer after 50 minutes wins when the caller permits an hour', async () => {
    jest.useFakeTimers();
    const p = phone();
    const result = requestConfirmation({ prompt: '?', channels: [p.channel], phoneWaitMs: 3_600_000 });
    await flush();
    jest.advanceTimersByTime(3_000_000);
    p.answer();
    expect(await result).toMatchObject({ answer: true, channel: 'phone' });
  });
  test('defaults to 30 minutes and caps requested time at eight hours', async () => {
    jest.useFakeTimers();
    for (const [given, elapsed] of [[undefined, 1_800_000], [99_000_000, 28_800_000], [0, 0]] as const) {
      const p = phone();
      let settled = false;
      const result = requestConfirmation({ prompt: '?', channels: [p.channel], phoneWaitMs: given }).then(r => { settled = true; return r; });
      await flush();
      if (elapsed) { jest.advanceTimersByTime(elapsed - 1); await flush(); expect(settled).toBe(false); }
      jest.advanceTimersByTime(elapsed ? 1 : 0); await flush();
      expect(await result).toMatchObject({ answer: false, channel: 'timeout' });
    }
  });
  test('an answer at the deadline cannot win, even before the timeout callback runs', async () => {
    jest.useFakeTimers();
    const p = phone();
    const result = requestConfirmation({ prompt: '?', channels: [p.channel], phoneWaitMs: 1_000 });
    await flush();
    jest.setSystemTime(Date.now() + 1_000);
    p.answer();
    expect(await result).toMatchObject({ answer: false, channel: 'timeout' });
  });
  test('non-phone and ineligible phone requests retain their explicit timeout', async () => {
    jest.useFakeTimers();
    for (const [channels, extra] of [[[other], {}], [[phone(false).channel, other], {}], [[phone().channel, other], { callsOwnPhones: false }]] as const) {
      // 출처: #63894 — fixture separates the explicit two-second non-phone timeout from the one-hour phone wait.
      const result = requestConfirmation({ prompt: '?', channels: [...channels], timeoutMs: 2000, phoneWaitMs: 3_600_000, ...extra });
      jest.advanceTimersByTime(2000); await flush();
      expect(await result).toMatchObject({ answer: false, channel: 'timeout' });
    }
  });
  test('an explicit timeout still governs an eligible phone without a phone override', async () => {
    jest.useFakeTimers();
    const result = requestConfirmation({ prompt: '?', channels: [phone().channel], timeoutMs: 1000 }); // 출처: #63894 merge — explicit caller timeout fixture
    await flush();
    jest.advanceTimersByTime(1000);
    expect(await result).toMatchObject({ answer: false, channel: 'timeout' });
  });
  test('financial approval ends at local midnight even when phone wait is longer', async () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 30, 23, 59, 0) });
    const result = requestConfirmation({ prompt: '?', channels: [phone().channel], phoneWaitMs: 3_600_000, moneyQuestion: true });
    jest.advanceTimersByTime(59_999); await flush();
    jest.advanceTimersByTime(1); await flush();
    expect(await result).toMatchObject({ answer: false, channel: 'timeout' });
  });
});
