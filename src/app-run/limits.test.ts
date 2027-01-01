import { expect, test } from 'bun:test';
import { createAppRequestLimits } from './limits.js';

test('isolates visitors and apps, counts refusals and rotates daily', () => {
  let now = 1000;
  const limits = createAppRequestLimits(() => now);
  for (let i = 0; i < 1000; i++) expect(limits.check('one', 'visitor-a').allowed).toBe(i < 60);
  for (let i = 0; i < 5; i++) expect(limits.check('one', 'visitor-b').allowed).toBe(true);
  expect(limits.check('two', 'visitor-a').allowed).toBe(true);
  const report = limits.snapshot('one');
  expect(report.refused).toBe(940);
  expect(report.visitors[0]?.refused).toBe(940);
  expect(JSON.stringify(report)).not.toContain('visitor-a');
  expect(limits.blockForDay('one', report.visitors[0]!.hash)).toBe(true);
  now += 60_000;
  expect(limits.check('one', 'visitor-a').allowed).toBe(false);
  now = 86_400_000;
  expect(limits.check('one', 'visitor-a').allowed).toBe(true);
  expect(limits.snapshot('one').refused).toBe(0);
});

test('app settings cannot raise ceilings and the aggregate cap is independent', () => {
  const limits = createAppRequestLimits(() => 1000);
  expect(limits.check('one', 'a', { appPerMinute: 1 }).allowed).toBe(true);
  expect(limits.check('one', 'b', { appPerMinute: 1 })).toEqual({ allowed: false, retryAfterSeconds: 59 });
  for (let i = 0; i < 60; i++) expect(limits.check('two', 'a', { visitorPerMinute: 1000 }).allowed).toBe(true);
  expect(limits.check('two', 'a', { visitorPerMinute: 1000 }).allowed).toBe(false);
});

test('visitor tracking has a bounded fail-closed capacity', () => {
  const limits = createAppRequestLimits(() => 1000);
  for (let i = 0; i < 10_000; i++) limits.check('one', `synthetic-${i}`);
  expect(limits.check('one', 'overflow').allowed).toBe(false);
  expect(limits.snapshot('one').visitors).toHaveLength(10_000);
  expect(limits.check('two', 'overflow').allowed).toBe(true);
});
