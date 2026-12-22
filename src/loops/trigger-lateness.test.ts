import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { clockTooFast, lateIncident, lateLoop, readLateness, type LateSubject } from './trigger-lateness.js';
import { loadTriggerHealthPolicy } from './trigger-memo.js';

const P = { cadenceFloorMinutes: 30, openAt: 3, clearBelow: 2 };
const audit: LateSubject = { graphId: 'op-landing-auditor', cadenceMs: 3_600_000, goalDeadlineMin: 15, registeredAt: '2026-12-01T00:00:00Z' };

test('the 12-22 landing audit: the 02:23Z window is late at 02:52Z even though nothing was dispatched', () => {
  expect(lateLoop(audit, '2026-12-22T01:23:00.000Z', Date.parse('2026-12-22T02:30:00Z'), P)).toBeNull();
  expect(lateLoop(audit, '2026-12-22T01:23:00.000Z', Date.parse('2026-12-22T02:52:00Z'), P)).toEqual({ graphId: 'op-landing-auditor', due: '2026-12-22T02:23:00.000Z', lateMin: 14, missedPeriod: false });
  expect(lateLoop(audit, '2026-12-22T01:23:00.000Z', Date.parse('2026-12-22T03:40:00Z'), P)?.missedPeriod).toBe(true);
  expect(lateLoop({ ...audit, cadenceMs: 120_000 }, '2026-12-22T01:23:00.000Z', Date.parse('2026-12-22T03:40:00Z'), P)).toBeNull();
});

test('a skipped window does not answer the schedule and is counted', () => {
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE graph_trigger_fires (graph_id TEXT, window TEXT, status TEXT)');
    const add = db.query('INSERT INTO graph_trigger_fires VALUES (?, ?, ?)');
    add.run('op-landing-auditor', '2026-12-21T20:23:00.000Z', 'done'); add.run('op-landing-auditor', '2026-12-21T21:23:00.000Z', 'stale-skipped');
    const l = readLateness(db, [audit], new Date('2026-12-21T22:20:00Z'), P);
    expect(l).toMatchObject({ skipped: 1, done: 0 });
    expect(l.late[0]).toMatchObject({ due: '2026-12-21T21:23:00.000Z', lateMin: 42 });
  } finally { db.close(); }
});

test('one incident for many loops: it opens at the line, holds with a margin and clears', () => {
  const late = (n: number, missedPeriod = false) => ({ late: Array.from({ length: n }, (_, i) => ({ graphId: `l${i}`, due: '', lateMin: 20 - i, missedPeriod })), skipped: 800, done: 300, sinceMin: 60 });
  expect(lateIncident(late(2), P, false)).toBeNull();
  expect(lateIncident(late(3), P, false)).toContain('제때 못 돈 루프 3개');
  expect(lateIncident(late(2), P, true)).toContain('건너뛴 몫 800');
  expect(lateIncident(late(1), P, true)).toBeNull();
  expect(lateIncident(late(1, true), P, false)).toContain('통째로 거른 것 1개');
});

test('the shipped policy carries the lateness lines', () => {
  expect(loadTriggerHealthPolicy().late).toEqual({ cadenceFloorMinutes: 30, openAt: 5, clearBelow: 3,
    stretch: { ratio: 2, hours: 6, minWindows: 3, lastRuns: 10, openAt: 10, clearBelow: 5 } });
});

test('the 12-22 waiver tick: a fast clock that really ran every hour is named with its run length, and registration warns', () => {
  const stretch = { ratio: 2, hours: 6, minWindows: 3, lastRuns: 10, openAt: 1, clearBelow: 1 };
  const now = new Date('2026-12-22T06:00:00Z'); const at = (min: number) => new Date(+now - min * 60_000).toISOString();
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE graph_trigger_fires (graph_id TEXT, window TEXT, status TEXT); CREATE TABLE graph_trigger_launches (graph_id TEXT, started_at TEXT, ended_at TEXT)');
    const fire = db.query('INSERT INTO graph_trigger_fires VALUES (?, ?, ?)');
    for (let i = 1; i < 90; i++) fire.run('review-waiver', at(i * 4), i % 15 === 0 ? 'done' : 'stale-skipped');
    for (let i = 1; i < 90; i++) fire.run('on-time', at(i * 4), 'done');
    fire.run('daily', at(30), 'stale-skipped');
    db.query('INSERT INTO graph_trigger_launches VALUES (?, ?, ?)').run('review-waiver', at(60), at(51.6));
    const subject = (graphId: string): LateSubject => ({ graphId, cadenceMs: 240_000, goalDeadlineMin: 25, registeredAt: at(9000) });
    const l = readLateness(db, ['review-waiver', 'on-time', 'daily'].map(subject), now, { ...P, stretch });
    expect(l.stretched).toEqual([{ graphId: 'review-waiver', due: 89, ran: 5, everyMin: 4, realMin: 71.2, runMin: 8.4 }]);
    expect(lateIncident(l, { ...P, stretch }, false)).toContain('review-waiver 정한 4분 · 실제 71.2분 · 한 번 8.4분');
    expect(clockTooFast(db, 'review-waiver', 240_000, stretch)).toContain('shorter than 2x its run (8.4 min');
    expect(clockTooFast(db, 'review-waiver', 1_020_000, stretch)).toBeNull();
    expect(clockTooFast(db, 'never-ran', 60_000, stretch)).toBeNull();
  } finally { db.close(); }
});
