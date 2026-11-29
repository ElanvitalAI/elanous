// ASSIGN-SINGLE-WRITER-AT-DOOR — the one «who already writes this cell» rule every assign door reads (kit/work-pull
// writerHold · openPrHolder · holdLine · the `door` section of graphs/policies/work-pull.yaml). Expected values are literals.
import { describe, expect, test } from 'bun:test';
import { holdLine, legacyPullPolicy, loadPullPolicy, openPrHolder, parsePullPolicy, writerHold, type DoorPr } from './index.js';

const NOW = Date.parse('2026-11-29T05:40:00.000Z');
const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString();
const policy = { ...legacyPullPolicy(), doorPrHoldMin: 240 };
const cell = { id: 'ONE-WRITER-CELL' };
const pr = (over: Partial<DoorPr> = {}): DoorPr => ({ number: 40761, title: 'fix: ONE-WRITER-CELL carry', branch: 'hand-w/carry', updatedAt: ago(30), author: 'HAND-W', ...over });

describe('writerHold — one rule for every assign door', () => {
  test('nothing known → the door may offer the cell', () => {
    expect(writerHold(cell, 'HAND-A1', { nowMs: NOW }, policy)).toBeUndefined();
    expect(writerHold(cell, '', { nowMs: NOW, prs: [] }, policy)).toBeUndefined();
  });

  test('a live writer event holds the cell against every other seat, not against the writer itself', () => {
    expect(writerHold(cell, 'HAND-A1', { nowMs: NOW, liveWriter: 'hand-w' }, policy)).toEqual({ holder: 'HAND-W', signal: 'writer', ref: 'writer:HAND-W' });
    expect(writerHold(cell, '', { nowMs: NOW, liveWriter: 'HAND-W' }, policy)).toEqual({ holder: 'HAND-W', signal: 'writer', ref: 'writer:HAND-W' });
    expect(writerHold(cell, 'HAND-W', { nowMs: NOW, liveWriter: 'HAND-W' }, policy)).toBeUndefined();
  });

  test('an unanswered work block holds the cell for the awaited seat only', () => {
    const block = { on: 'HAND-W', by: 'HAND-A3', state: 'blocked' as const };
    expect(writerHold(cell, 'HAND-A1', { nowMs: NOW, block }, policy)).toEqual({ holder: 'HAND-W', signal: 'block', ref: 'blocked-on:HAND-W by HAND-A3' });
    expect(writerHold(cell, 'HAND-A3', { nowMs: NOW, block }, policy)).toEqual({ holder: 'HAND-W', signal: 'block', ref: 'blocked-on:HAND-W by HAND-A3' });
    expect(writerHold(cell, 'HAND-W', { nowMs: NOW, block }, policy)).toBeUndefined();
  });

  test('an answered block: inside the grace the parking hand gets it back; after it the cell is free', () => {
    expect(writerHold(cell, 'HAND-A1', { nowMs: NOW, block: { on: 'HAND-W', by: 'HAND-A3', state: 'reserved' } }, policy)).toEqual({ holder: 'HAND-A3', signal: 'block', ref: 'reoffer:HAND-A3' });
    expect(writerHold(cell, 'HAND-A3', { nowMs: NOW, block: { on: 'HAND-W', by: 'HAND-A3', state: 'reoffer' } }, policy)).toBeUndefined();
    expect(writerHold(cell, 'HAND-A1', { nowMs: NOW, block: { on: 'HAND-W', by: 'HAND-A3', state: 'ready' } }, policy)).toBeUndefined();
  });

  test('an open PR (draft too) naming the cell from another seat holds it within door.open_pr_hold_min', () => {
    expect(writerHold(cell, 'HAND-A1', { nowMs: NOW, prs: [pr()] }, policy)).toEqual({ holder: 'HAND-W', signal: 'open-pr', ref: '#40761' });
    expect(writerHold(cell, 'HAND-A1', { nowMs: NOW, prs: [pr({ updatedAt: ago(240) })] }, policy)).toEqual({ holder: 'HAND-W', signal: 'open-pr', ref: '#40761' });
    expect(writerHold(cell, 'HAND-A1', { nowMs: NOW, prs: [pr({ updatedAt: ago(241) })] }, policy)).toBeUndefined();
    expect(writerHold(cell, 'HAND-W', { nowMs: NOW, prs: [pr()] }, policy)).toBeUndefined();
  });

  test('PR naming = the id as a whole token in title/branch or a «칸: ID» body line; an unattributed PR holds nothing', () => {
    expect(openPrHolder('ONE-WRITER-CELL', 'HAND-A1', [pr({ title: 'carry next dev version', branch: 'hand-w/one-writer-cell' })], NOW, policy)).toEqual({ holder: 'HAND-W', signal: 'open-pr', ref: '#40761' });
    expect(openPrHolder('ONE-WRITER-CELL', 'HAND-A1', [pr({ title: 'carry next dev version', branch: 'hand-w/x', body: '칸: `ONE-WRITER-CELL`' })], NOW, policy)).toEqual({ holder: 'HAND-W', signal: 'open-pr', ref: '#40761' });
    expect(openPrHolder('ONE-WRITER-CELL', 'HAND-A1', [pr({ title: 'see ONE-WRITER-CELL-FU', branch: 'hand-w/one-writer-cell-fix' })], NOW, policy)).toBeUndefined();
    expect(openPrHolder('ONE-WRITER-CELL', 'HAND-A1', [pr({ author: null })], NOW, policy)).toBeUndefined();
    expect(openPrHolder('ONE-WRITER-CELL', 'HAND-A1', [pr({ updatedAt: 'not a date' })], NOW, policy)).toBeUndefined();
  });

  test('order: the writer event first, then the block, then the PR', () => {
    const facts = { nowMs: NOW, liveWriter: 'HAND-X', block: { on: 'HAND-W', by: 'HAND-A3', state: 'blocked' as const }, prs: [pr()] };
    expect(writerHold(cell, 'HAND-A1', facts, policy)?.signal).toBe('writer');
    expect(writerHold(cell, 'HAND-A1', { ...facts, liveWriter: undefined }, policy)?.signal).toBe('block');
  });

  test('holdLine records the refusals in one line (cap then +rest)', () => {
    const rows = [1, 2, 3].map((i) => ({ cell: `C${i}`, hold: { holder: 'HAND-W', signal: 'block' as const, ref: 'blocked-on:HAND-W by HAND-A3' } }));
    expect(holdLine(rows, 2)).toBe('C1→HAND-W(block blocked-on:HAND-W by HAND-A3) · C2→HAND-W(block blocked-on:HAND-W by HAND-A3) · +1');
    expect(holdLine(rows.slice(0, 1))).toBe('C1→HAND-W(block blocked-on:HAND-W by HAND-A3)');
  });
});

describe('door policy (graphs/policies/work-pull.yaml)', () => {
  const base = 'version: 1\ncoordinator_depths: [1, 2]\norder:\n  priorities: [P0, P1, P2]\nwriter:\n  lease_min: 45\n  progress: [claim]\nblock:\n  resolve_on: [reply-to]\n';
  test('door.open_pr_hold_min is read; absent = the writer lease', () => {
    expect(parsePullPolicy(`${base}door:\n  open_pr_hold_min: 90\n`).doorPrHoldMin).toBe(90);
    expect(parsePullPolicy(base).doorPrHoldMin).toBe(45);
    expect(() => parsePullPolicy(`${base}door:\n  open_pr_hold_min: -1\n`)).toThrow('door.open_pr_hold_min must be a number ≥ 0');
  });
  test('the shipped policy holds an open PR for 240 minutes', () => {
    expect(loadPullPolicy().doorPrHoldMin).toBe(240);
  });
});
