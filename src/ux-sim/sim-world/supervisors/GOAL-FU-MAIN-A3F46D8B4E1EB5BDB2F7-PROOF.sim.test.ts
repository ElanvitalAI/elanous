import { expect, test } from 'bun:test';
import { simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-A3F46D8B4E1EB5BDB2F7-PROOF.js';
import { checkoutRunUnblocked, everyCheckoutProgressed, noStallScene } from '../fleet/subagent-no-stall.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('real checkout scene rejects progress from only one checkout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'per-checkout-'));
  try {
    const got = await noStallScene(root, 2);
    expect(everyCheckoutProgressed(got.completed, got.observed)).toBe(true);
    expect(everyCheckoutProgressed(got.completed, got.observed.slice(0, 1))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);

test('a long loop stall after every checkout has pulsed is rejected', async () => {
  const root = mkdtempSync(join(tmpdir(), 'checkout-stall-'));
  let injected = false;
  try {
    const got = await noStallScene(root, 2, false, 5, undefined, observed => {
      if (!injected && observed.size >= 4) { injected = true; Bun.sleepSync(1300); } // 출처: #55146 four checkouts and 1200 ms slow checkout ceiling
    });
    expect(injected).toBe(true);
    expect(everyCheckoutProgressed(got.completed, got.observed)).toBe(true);
    expect(got.longest).toBeGreaterThanOrEqual(1200); // 출처: #55146 SLOW_MS ceiling
    expect(checkoutRunUnblocked(got, 10000)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);

test('the stall ceiling is strict and checkout progress is still required', () => {
  const completed = ['one', 'two', 'three', 'four'];
  expect(checkoutRunUnblocked({ completed, observed: completed, longest: 1199 }, 2000)).toBe(true);
  expect(checkoutRunUnblocked({ completed, observed: completed, longest: 1200 }, 2000)).toBe(false);
  expect(checkoutRunUnblocked({ completed, observed: ['one'], longest: 10 }, 2000)).toBe(false);
  expect(checkoutRunUnblocked({ completed: [], observed: [], longest: 0 }, 2000)).toBe(false);
});

test('each of four distinct checkouts must have its own pulse', () => {
  const completed = ['one', 'two', 'three', 'four'];
  expect(everyCheckoutProgressed(completed, ['one'])).toBe(false);
  expect(everyCheckoutProgressed(completed, ['one', 'two', 'three', 'four'])).toBe(true);
  expect(everyCheckoutProgressed([], [])).toBe(false);
  expect(everyCheckoutProgressed(['one', 'one', 'three', 'four'], ['one', 'three', 'four'])).toBe(false);
  expect(everyCheckoutProgressed(['one', 'two', 'three'], ['one', 'two', 'three'])).toBe(false);
  expect(everyCheckoutProgressed(completed, ['one', 'two', 'three', 'unknown'])).toBe(false);
  expect(everyCheckoutProgressed([...completed, 'snapshot'], ['one', 'two', 'three', 'four'])).toBe(false);
  expect(everyCheckoutProgressed([...completed, 'snapshot'], ['one', 'two', 'three', 'four', 'snapshot'])).toBe(true);
});

test('recovery proof runs the original test and records its output', async () => {
  expect(simWorldScenes('supervisors')?.has('GOAL-FU-MAIN-A3F46D8B4E1EB5BDB2F7-PROOF')).toBe(true);
  const events: { name: string; data: unknown }[] = [];
  const result = await simWorldScenarios[0]!.run({ recorder: { event(name: string, data: unknown) { events.push({ name, data }); } } } as Parameters<typeof simWorldScenarios[0]['run']>[0]);
  expect(result).toEqual({ ok: true });
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ name: 'recovery.test-failure', data: { status: 0, testName: 'SUBAGENT-NO-STALL passes in both SimKit engines' } });
  expect((events[0]!.data as { output: string }).output).toMatch(/\b1 pass\b/);
  expect((events[0]!.data as { output: string }).output).toMatch(/\b0 fail\b/);
}, 100_000);
