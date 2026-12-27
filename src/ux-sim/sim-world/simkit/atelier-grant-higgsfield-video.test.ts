import { expect, test } from 'bun:test';
import { runVideoSeat } from './atelier-grant-higgsfield-video.js';

test('one seat calls the fake video provider once through retries', async () => {
  const result = await runVideoSeat(false);
  expect(result.firstProviderCalls).toBe(1);
  expect(result.afterSecondProviderCalls).toBe(1);
  expect(result.sameKeyProviderCalls).toBe(1);
});

test('overlapping requests for one seat call the fake video provider once and hold one amount', async () => {
  const result = await runVideoSeat(false, undefined, { concurrent: true });
  expect(result.firstProviderCalls).toBe(1);
  expect(result.holds).toBe(1);
  expect(result.held).toBeGreaterThan(0); // 출처: 내부 문서 `RFC-sim-edge-creator`
  expect(result.committed).toBe(result.held);
});
