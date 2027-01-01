import { expect, test } from 'bun:test';
import { noteState, observedState } from './state.js';

test('observations are scoped, monotonic, retained and expire exactly at their period', () => {
  const root = crypto.randomUUID();
  const now = Date.now() - 1000;
  expect(noteState(root, 'one', { state: 'alive', observedAt: now, healthPeriodMs: 100, aliveSince: now, restartsToday: 0, lastHealth: { ok: true, at: now } })).toBe(true);
  expect(observedState(root, 'one', now + 99)?.lastHealth).toEqual({ ok: true, at: now });
  expect(observedState(root, 'one', now + 100)).toBeUndefined();
  expect(observedState(root, 'one', now - 1)).toBeUndefined();
  expect(observedState(root, 'two', now)).toBeUndefined();
  expect(observedState(root + '-other', 'one', now)).toBeUndefined();
  expect(noteState(root, 'one', { state: 'failing', observedAt: now + 1, healthPeriodMs: 100, restartsToday: 0 })).toBe(true);
  expect(observedState(root, 'one', now + 1)?.aliveSince).toBe(now);
  expect(noteState(root, 'one', { state: 'alive', observedAt: now, healthPeriodMs: 100, restartsToday: 0 })).toBe(false);
  expect(observedState(root, 'one', now + 1)?.state).toBe('failing');
});

test('a newer observation cannot replace the latest health result with an older result', () => {
  const root = crypto.randomUUID();
  const now = Date.now() - 100;
  expect(noteState(root, 'one', { state: 'alive', observedAt: now, healthPeriodMs: 1000, restartsToday: 0, lastHealth: { ok: true, at: now } })).toBe(true);
  expect(noteState(root, 'one', { state: 'asleep', observedAt: now + 1, healthPeriodMs: 1000, asleepSince: now + 1, restartsToday: 0, lastHealth: { ok: false, at: now - 1 } })).toBe(true);
  expect(observedState(root, 'one', now + 1)?.lastHealth).toEqual({ ok: true, at: now });
});

test('invalid and future observations do not become healthy', () => {
  const root = crypto.randomUUID();
  const now = Date.now();
  expect(noteState(root, 'x', { state: 'alive', observedAt: now + 100000, healthPeriodMs: 100, restartsToday: 0 })).toBe(false);
  expect(noteState(root, 'x', { state: 'alive', observedAt: now, healthPeriodMs: 0, restartsToday: 0 })).toBe(false);
  expect(noteState(root, 'x', { state: 'alive', observedAt: now, healthPeriodMs: 100, restartsToday: -1 })).toBe(false);
  expect(observedState(root, 'x')).toBeUndefined();
});
