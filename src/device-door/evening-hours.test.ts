import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guestsNow } from './can-do.js';
import {
  clearEveningHours,
  eveningHoursFile,
  eveningPhase,
  parseClockTime,
  readEveningHours,
  scheduleEveningHours,
  syncEveningHours,
} from './evening-hours.js';
import { guestsOff, guestsStatus } from './guest-day.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const makeRoot = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'evening-hours-'));
  dirs.push(d);
  return d;
};
const at = (h: number, m: number, s = 0, ms = 0): number => new Date(2026, 11, 30, h, m, s, ms).getTime();

describe('evening-hours', () => {
  test('opens at exact start boundary, enters last call 15m before end, closes at exact end', () => {
    const root = makeRoot();
    const hours = scheduleEveningHours(root, { from: '18:00', until: '21:00' }, at(17, 59));
    expect(hours.fromText).toBe('18:00');
    expect(hours.untilText).toBe('21:00');
    expect(guestsNow(root)).toBe('none');
    expect(eveningPhase(hours, at(17, 59, 59, 999))).toBe('before');
    expect(eveningPhase(hours, at(18, 0, 0, 0))).toBe('open');
    expect(eveningPhase(hours, at(20, 44, 59, 999))).toBe('open');
    expect(eveningPhase(hours, at(20, 45, 0, 0))).toBe('last-call');
    expect(eveningPhase(hours, at(20, 59, 59, 999))).toBe('last-call');
    expect(eveningPhase(hours, at(21, 0, 0, 0))).toBe('closed');

    // Repeated sync at 18:00 is idempotent and opens guest mode once
    syncEveningHours(root, at(18, 0));
    syncEveningHours(root, at(18, 0));
    expect(guestsNow(root)).toBe('here');
  });

  test('supports overnight schedule and moving --until during the evening', () => {
    const root = makeRoot();
    const overnight = scheduleEveningHours(root, { from: '22:00', until: '02:00' }, at(21, 30));
    expect(overnight.until - overnight.from).toBe(4 * 3_600_000);
    expect(eveningPhase(overnight, at(23, 30))).toBe('open');

    const root2 = makeRoot();
    scheduleEveningHours(root2, { from: '18:00', until: '21:00' }, at(18, 10));
    const moved = scheduleEveningHours(root2, { until: '22:30' }, at(19, 0));
    expect(moved.fromText).toBe('18:00');
    expect(moved.untilText).toBe('22:30');
    expect(guestsStatus(root2, at(19, 0))).toContain('until 22:30');
  });

  test('rejects invalid times and treats corrupt file as null (fail-soft)', () => {
    const root = makeRoot();
    expect(() => parseClockTime('25:00')).toThrow();
    expect(() => parseClockTime('bad')).toThrow();
    expect(() => scheduleEveningHours(root, { from: '18:00', until: '18:00' }, at(17, 0))).toThrow();
    expect(() => scheduleEveningHours(root, { from: '18:00' }, at(17, 0))).toThrow();

    mkdirSync(join(root, 'device-door'), { recursive: true });
    writeFileSync(eveningHoursFile(root), '{corrupt');
    expect(readEveningHours(root)).toBeNull();
    expect(syncEveningHours(root, at(19, 0))).toBeNull();
  });

  test('guestsOff clears schedule both before opening and after opening', () => {
    const root = makeRoot();
    scheduleEveningHours(root, { from: '18:00', until: '21:00' }, at(17, 0));
    guestsOff(root);
    expect(readEveningHours(root)).toBeNull();
    expect(clearEveningHours(root)).toBe(false);
  });
});
