import { expect, test } from 'bun:test';
import { countIdleHands, landedLastHour } from '../../src/fed-observe/kpi-definitions.js';

test('counts first-parent commits in the past 60 minutes', () => {
  const now = new Date('2026-12-07T12:00:00Z');
  const stdout = [
    '2026-12-07T11:59:00Z\tSquashed change (#10)',
    '2026-12-07T11:50:00Z\tDirect commit',
    '2026-12-07T11:40:00Z\tRebased change (#11)',
    '2026-12-07T11:30:00Z\tAnother direct commit',
    '2026-12-07T11:00:00Z\tLanding (#12)',
    '2026-12-07T10:59:00Z\tOutside window (#13)',
  ].map((line, i) => line.replace('\t', `\0sha${i}\0`) + '\0\0').join('');
  expect(landedLastHour(now, args => {
    expect(args.slice(0, 4)).toEqual(['log', 'origin/main', '--first-parent', '--since=2026-12-07T11:00:00.000Z']);
    return { status: 0, stdout };
  })).toBe(5);
});

test('counts only pane-backed idle hands with ready work and counts no-pane separately', () => {
  const counts = countIdleHands([
    { seat: 'HAND-02', state: 'no-pane' },
    { seat: 'HAND-04', state: 'no-pane' },
    { seat: 'HAND-16', state: 'no-pane' },
    { seat: 'HAND-01', state: 'idle' },
    { seat: 'HAND-03', state: 'working' },
  ], ['HAND-02', 'HAND-04', 'HAND-16', 'HAND-01', 'HAND-03', 'HAND-99']);
  expect(counts.idleWithWork).toEqual(['HAND-01']);
  expect(counts.idleWithWork).toHaveLength(1);
  expect(counts.noPane).toBe(3);
  expect(countIdleHands(null, ['HAND-01'])).toEqual({ idleWithWork: null, noPane: null });
});
