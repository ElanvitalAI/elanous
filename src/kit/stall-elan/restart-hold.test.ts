import { expect, test } from 'bun:test';
import { restartHold } from './restart-hold.js';

const limits = { quietStartMin: 200, quietEndMin: 420, personQuietMin: 30 };
const kst = (hhmm: string): number => Date.parse(`2026-12-23T${hhmm}:00+09:00`);
const at = (hhmm: string, more: object = {}) => restartHold({ nowMs: kst(hhmm), working: false, personAtMs: null, ...more }, limits);

test('no restart between 03:20 and 07:00 KST', () => {
  expect([at('03:19'), at('03:20'), at('06:59'), at('07:00')]).toEqual([null, 'release-hours', 'release-hours', null]);
});
test('a running turn, a recent person and an unknown person each hold the restart', () => {
  expect(at('12:00', { working: true })).toBe('turn-running');
  expect(at('12:00', { personAtMs: undefined })).toBe('person-unknown');
  expect(at('12:00', { personAtMs: kst('11:31') })).toBe('person-recent');
  expect(at('12:00', { personAtMs: kst('11:30') })).toBeNull();
});
