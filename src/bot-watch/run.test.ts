import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWatch, wakeWatch, stopWatch, type WatchCard } from './run.js';
import { recallBotNotes } from '../bot-memory/recall.js';
import { openSchedulesDb } from '../domains/schedule-registry.js';
import { ChatClock, chatClockPolicy } from '../domains/chat-clock.js';

test('the existing clock drives a watch, persists its automation note and stops', async () => {
  const root = mkdtempSync(join(tmpdir(), 'watch-clock-'));
  try {
    let reading = 'one\ntwo';
    const cards: WatchCard[] = [];
    const deps = { root, read: async () => reading, card: async (c: WatchCard) => { cards.push(c); } };
    const watch = await createWatch({ bot: 'bot', cron: '0 9 * * *', timezone: 'UTC', list: ['words'], sessionId: 'chat' }, deps);
    const open = () => openSchedulesDb(join(root, 'schedules.db'));
    let db = open();
    expect(db.query('SELECT COUNT(*) AS n FROM schedule_registry').get()).toEqual({ n: 1 });
    db.run('UPDATE chat_clock SET since=? WHERE id=?', ['2029-12-31T00:00:00.000Z', watch.id]);
    db.close();
    let now = new Date('2030-01-01T09:00:00Z');
    const clock = new ChatClock({ openDb: open, policy: chatClockPolicy(), now: () => now, hasConversation: () => true,
      turn: async () => { throw new Error('watch must not use agent tools'); },
      watch: async (job, due) => wakeWatch(job.id, due, { ...deps, claimed: true }) });
    expect(await clock.check()).toBe(1);
    expect(cards).toEqual([]);
    let notes = await recallBotNotes(root, 'bot', { kind: 'automation' });
    expect(notes.notes).toHaveLength(1);
    expect(notes.notes[0]!.source).toBe('automation');
    reading = 'one\nthree'; now = new Date('2030-01-02T09:00:00Z');
    expect(await clock.check()).toBe(1);
    expect(cards).toEqual([{ changes: ['three'], removed: ['two'] }]);
    expect(await clock.check()).toBe(0);
    await stopWatch(watch.id, deps);
    now = new Date('2030-01-03T09:00:00Z');
    expect(await clock.check()).toBe(0);
    notes = await recallBotNotes(root, 'bot', { kind: 'automation' });
    expect(JSON.parse(notes.notes[0]!.text)).toEqual({ words: ['one', 'three'] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unreadable readings do not erase the prior reading', async () => {
  const root = mkdtempSync(join(tmpdir(), 'watch-unreadable-'));
  try {
    let reading: string | null = 'one';
    const cards: WatchCard[] = [];
    const deps = { root, read: async () => { if (reading === null) throw new Error('offline'); return reading; }, card: async (c: WatchCard) => { cards.push(c); } };
    const watch = await createWatch({ bot: 'bot', cron: '0 9 * * *', list: ['place'] }, deps);
    await wakeWatch(watch.id, '2030-01-01T09:00:00Z', deps);
    reading = null; await wakeWatch(watch.id, '2030-01-02T09:00:00Z', deps);
    reading = 'two'; await wakeWatch(watch.id, '2030-01-03T09:00:00Z', deps);
    expect(cards).toEqual([{ unreadable: ['place'] }, { changes: ['two'], removed: ['one'] }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
