import { test, expect } from 'bun:test';
import { liveStewardAssign } from './steward-live.js';

test('owner-idle assignment rechecks the live duration', async () => {
  let calls = 0;
  const assign = liveStewardAssign('DSP', { now: () => 1_000_000, panes: async () => [{ seat: 'HAND', status: { state: 'IDLE', since: 999_000 } }], send: async () => { calls++; return { ok: true }; } });
  const result = await assign({ id: 'RO-1', kind: 'assign', seat: 'HAND', idleMin: 20, cell: 'C', title: 'c', priority: 'P0', why: 'owner-idle' }, '1');
  expect(result.ok).toBe(false);
  expect(!result.ok && result.code).toBe("owner-idle-too-short");
  expect(calls).toBe(0);
});
