import { expect, test } from 'bun:test';
import type { Device } from './device-list.js';
import { createHostQuestionRemind } from './host-question-remind.js';
import type { RawAsk } from './what-it-sees.js';

const dev = (id: string, may: ('see' | 'say' | 'decide')[] = ['see', 'decide'], shared = false): Device => ({
  id,
  hash: 'a'.repeat(64),
  name: id,
  kind: shared ? 'lg' : 'phone',
  may,
  shared,
  titles: true,
  answers: true,
  createdAt: '2026-12-30T00:00:00.000Z',
  lastSeen: '2026-12-30T00:00:00.000Z',
});

const ask = (key: string, title = 'Approve guest song?'): RawAsk => ({
  key,
  title,
  reversible: true,
  can: ['yes', 'no'],
  as: 'v1',
});

test('answering before reminder stops all reminders and second-person follow-ups at once', async () => {
  let now = 1_000;
  const sent: [string, string, string][] = [];
  const t = createHostQuestionRemind({
    now: () => now,
    remindAfterMs: 30_000,
    escalateAfterMs: 60_000,
    sendRemind: (a, d) => { sent.push(['remind', a.key, d.id]); return true; },
    sendEscalate: (a, d) => { sent.push(['escalate', a.key, d.id]); return true; },
  });
  const devices = [dev('host-1'), dev('host-2')];
  t.sync([ask('q1')], now);
  now += 29_999;
  t.step(now, devices);
  t.cancel('q1');
  now += 100_000;
  t.sync([], now);
  t.step(now, devices);
  await Promise.resolve();
  expect(sent).toEqual([]);
  expect(t.stateOf('q1')).toBe('idle');
});

test('answering after reminder cancels second-person escalation and queued work', async () => {
  let now = 1_000;
  const sent: [string, string, string][] = [];
  const queue: { fn: () => void; cancelled: boolean }[] = [];
  const t = createHostQuestionRemind({
    now: () => now,
    remindAfterMs: 30_000,
    escalateAfterMs: 60_000,
    schedule: (fn) => {
      const item = { fn, cancelled: false };
      queue.push(item);
      return () => { item.cancelled = true; };
    },
    sendRemind: (a, d) => { sent.push(['remind', a.key, d.id]); return true; },
    sendEscalate: (a, d) => { sent.push(['escalate', a.key, d.id]); return true; },
  });
  const devices = [dev('host-1'), dev('host-2'), dev('tv-1', ['see'], true)];
  t.sync([ask('q2')], now);
  now += 30_000;
  t.step(now, devices);
  expect(t.pendingCount('q2')).toBe(1);
  // Flush the reminder
  for (const item of queue.splice(0)) if (!item.cancelled) item.fn();
  expect(sent).toEqual([['remind', 'q2', 'host-1']]);

  // Escalation is queued at 60_000, then answer arrives before queue flushes
  now += 30_000;
  t.step(now, devices);
  expect(t.pendingCount('q2')).toBe(1);
  t.cancel('q2');
  expect(t.pendingCount('q2')).toBe(0);
  for (const item of queue.splice(0)) if (!item.cancelled) item.fn();
  expect(sent).toEqual([['remind', 'q2', 'host-1']]);
});

test('stale asks snapshot after answer does not re-arm the same question', async () => {
  let now = 1_000;
  const sent: [string, string, string][] = [];
  const t = createHostQuestionRemind({
    now: () => now,
    remindAfterMs: 100,
    escalateAfterMs: 200,
    sendRemind: (a, d) => { sent.push(['remind', a.key, d.id]); return true; },
    sendEscalate: (a, d) => { sent.push(['escalate', a.key, d.id]); return true; },
  });
  const devices = [dev('host-1'), dev('host-2')];
  const q = ask('q3');
  t.sync([q], now);
  t.cancel('q3');
  // Stale snapshot still includes q3
  t.sync([q], now + 50);
  now += 500;
  t.step(now, devices);
  await Promise.resolve();
  expect(sent).toEqual([]);
});
