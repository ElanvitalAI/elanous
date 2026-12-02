// SEAT-UPDATE-HOLD-KNOB — unit contract of the hold ledger: reason · until · owner, expiry reads as released,
// validation of the write door (future until with timezone · ≤ 24 h · a non-empty reason), and the one refusal line
// both CLI doors and the graph's migrate step print.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  SEAT_UPDATE_HOLD_MAX_MS,
  clearSeatUpdateHold,
  readSeatUpdateHold,
  seatUpdateHoldLine,
  seatUpdateHoldPath,
  writeSeatUpdateHold,
} from './seat-update-hold.js';

const NOW = Date.parse('2026-12-01T09:20:00Z');

test('write→read: a hold with reason·until·owner reads back from els/seat-update-hold.json and renders one refusal line', () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-update-hold-'));
  try {
    const hold = writeSeatUpdateHold(root, { reason: '깨진 판 회피 — 터미널 부팅 결함', until: '2026-12-01T18:30:00+09:00', owner: 'OP' }, new Date(NOW));
    expect(hold).toEqual({ reason: '깨진 판 회피 — 터미널 부팅 결함', until: '2026-12-01T18:30:00+09:00', owner: 'OP', setAt: new Date(NOW).toISOString() });
    expect(seatUpdateHoldPath(root)).toBe(join(root, 'els', 'seat-update-hold.json'));
    expect(readSeatUpdateHold(root, new Date(NOW + 1000))).toEqual(hold);
    const line = seatUpdateHoldLine(hold);
    expect(line).toContain('seat-update-hold: 깨진 판 회피 — 터미널 부팅 결함');
    expect(line).toContain('until 2026-12-01T18:30:00+09:00');
    expect(line).toContain('owner OP');
    expect(readFileSync(seatUpdateHoldPath(root), 'utf8')).toContain('"owner":"OP"');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('auto-release: a hold past its until reads as released — the file stays (the next `on` overwrites it)', () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-update-hold-'));
  try {
    writeSeatUpdateHold(root, { reason: '짧은 점검', until: '2026-12-01T09:21:00Z' }, new Date(NOW));
    expect(readSeatUpdateHold(root, new Date(NOW + 30_000))).not.toBeNull();  // half a minute in: still held
    expect(readSeatUpdateHold(root, new Date(NOW + 61_000))).toBeNull();       // deadline passed: released
    expect(readFileSync(seatUpdateHoldPath(root), 'utf8')).toContain('짧은 점검'); // untouched for the overwrite race
    const next = writeSeatUpdateHold(root, { reason: '재연장', until: '2026-12-01T10:00:00Z' }, new Date(NOW + 62_000));
    expect(readSeatUpdateHold(root, new Date(NOW + 63_000))).toEqual(next);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('write rejects: a past until · an until without timezone · an until beyond the 24 h cap · an empty reason', () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-update-hold-'));
  try {
    expect(() => writeSeatUpdateHold(root, { reason: 'x', until: '2026-12-01T09:00:00Z' }, new Date(NOW))).toThrow(/until/);
    expect(() => writeSeatUpdateHold(root, { reason: 'x', until: '2026-12-01T10:20:00' }, new Date(NOW))).toThrow(/until/);
    expect(() => writeSeatUpdateHold(root, { reason: 'x', until: new Date(NOW + SEAT_UPDATE_HOLD_MAX_MS + 60_000).toISOString() }, new Date(NOW))).toThrow(/24/);
    expect(() => writeSeatUpdateHold(root, { reason: '   ', until: '2026-12-01T10:20:00Z' }, new Date(NOW))).toThrow(/reason/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('off clears the hold; a clean state root reads as no hold at all', () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-update-hold-'));
  try {
    expect(readSeatUpdateHold(root, new Date(NOW))).toBeNull();
    expect(clearSeatUpdateHold(root)).toBe(false);
    writeSeatUpdateHold(root, { reason: '일시 정지', until: '2026-12-01T12:00:00Z' }, new Date(NOW));
    expect(clearSeatUpdateHold(root)).toBe(true);
    expect(readSeatUpdateHold(root, new Date(NOW))).toBeNull();
    expect(clearSeatUpdateHold(root)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
