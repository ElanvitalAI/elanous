import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NoticeLedger } from './notice-ledger.js';
import { NoticeDoor } from './notice-door.js';
import { awaySinceComputerView } from './away.js';

test('computer view survives reopening and stale updates do not move it backwards', () => {
  const dir = mkdtempSync(join(tmpdir(), 'away-view-'));
  const path = join(dir, 'notices.db');
  const first = new NoticeLedger(path), second = new NoticeLedger(path);
  try {
    const door = new NoticeDoor(first, { now: () => 2000 });
    const beat = { page: 'page', device: 'desktop', kind: 'computer' as const, front: true, idleMs: 0, places: [], can: true };
    door.beat({ ...beat, front: false });
    expect(awaySinceComputerView(first).since).toBeNull();
    door.beat(beat);
    second.markAwayView(1000);
    expect(second.awayView()).toBe(2000);
    first.markAwayView(2000);
    expect(first.awayView()).toBe(2000);
  } finally { first.close(); second.close(); }
  const reopened = new NoticeLedger(path);
  try { expect(reopened.awayView()).toBe(2000); }
  finally { reopened.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('acknowledged (opened or cleared) notices are excluded while subsequent updates remain', () => {
  const dir = mkdtempSync(join(tmpdir(), 'away-ack-'));
  const ledger = new NoticeLedger(join(dir, 'notices.db'));
  let now = 1000;
  const door = new NoticeDoor(ledger, { now: () => now });
  try {
    door.beat({ page: 'p', device: 'desktop', kind: 'computer', front: true, idleMs: 0, places: [], can: true });
    now = 2000;
    door.happened({ key: 'opened-job', kind: 'task_done', name: 'Opened', place: 'chat:1', url: '/app/chat' });
    door.happened({ key: 'cleared-job', kind: 'task_failed', name: 'Cleared', place: 'chat:1', url: '/app/chat' });
    door.happened({ key: 'kept-job', kind: 'task_done', name: 'Kept', place: 'chat:1', url: '/app/chat' });
    now = 2500;
    door.opened('opened-job');
    ledger.set('cleared-job', { cleared: 1 });
    door.happened({ key: 'waiting-job', kind: 'task_waiting', name: 'Waiting', place: 'chat:1', url: '/app/chat' });
    const away = awaySinceComputerView(ledger);
    expect(away.completed.map(item => item.name)).toEqual(['Kept']);
    expect(away.failed).toEqual([]);
  } finally {
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an away account requires more than two hours and two known happenings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'away-account-'));
  const ledger = new NoticeLedger(join(dir, 'notices.db'));
  let now = 1000;
  const door = new NoticeDoor(ledger, { now: () => now });
  try {
    ledger.markAwayView(now);
    now++;
    door.happened({ key: 'one', kind: 'task_done', name: 'one', place: 'chat', url: '/app/chat' });
    door.happened({ key: 'two', kind: 'task_failed', name: 'two', place: 'chat', url: '/app/chat' });
    expect(awaySinceComputerView(ledger, 1000 + 2 * 60 * 60 * 1000).failed).toEqual([]);
    const result = awaySinceComputerView(ledger, 1001 + 2 * 60 * 60 * 1000);
    expect(result.failed.map(row => row.name)).toEqual(['two']);
    expect(result.completed.map(row => row.name)).toEqual(['one']);
    ledger.markAwayView(result.through);
    expect(awaySinceComputerView(ledger, result.through + 3 * 60 * 60 * 1000).completed).toEqual([]);
  } finally { ledger.close(); rmSync(dir, { recursive: true, force: true }); }
});
