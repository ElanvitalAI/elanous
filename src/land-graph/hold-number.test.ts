import { test, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearHold, holdVerdict, holdsPath, readHolds, setHold } from './land-graph.js';
import { heldOpenPrs } from './carried-hold.js';
import { readHoldFailClosed } from './train/op-enqueue.js';

test('setHold rejects non-positive-integer PR numbers without touching the file', () => {
  const root = mkdtempSync(join(tmpdir(), 'hold-number-'));
  try {
    mkdirSync(join(root, 'land-graph'));
    const before = '{"42":{"reason":"keep","by":"DIRECTOR","at":"2026-01-01"}}';
    writeFileSync(holdsPath(root), before);
    for (const pr of [NaN, 0, -1, 1.5, Infinity]) {
      expect(() => setHold(root, pr, 'test', 'OP')).toThrow('positive integer');
      expect(readFileSync(holdsPath(root), 'utf8')).toBe(before);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('bad keys warn once and every reader retains real holds and release protections', () => {
  const root = mkdtempSync(join(tmpdir(), 'hold-keys-'));
  const oldWarn = console.warn, lines: string[] = [];
  try {
    mkdirSync(join(root, 'land-graph'));
    console.warn = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    const record = { reason: 'keep', by: 'DIRECTOR', at: '2026-01-01' };
    for (const key of ['#58257', ' 58257 ']) {
      writeFileSync(holdsPath(root), JSON.stringify({ NaN: null, [key]: record }));
      expect(readHolds(root)['58257']).toEqual(record);
      expect(holdVerdict(readHolds(root)['58257']).block).toContain('DIRECTOR');
      expect(heldOpenPrs(root, { root, slug: 'org/repo' } as never).map(h => h.pr)).toEqual([58257]);
      expect(readHoldFailClosed(holdsPath(root), 58257)).toBe('keep (by DIRECTOR)');
      expect(() => setHold(root, 58257, 'replace', 'OP')).toThrow('only DIRECTOR');
      expect(clearHold(root, 58257, h => h.by !== 'DIRECTOR')).toBe(false);
      expect(readHolds(root)['58257']).toEqual(record);
    }
    expect(lines.filter(line => line.includes('"NaN"'))).toHaveLength(1);
    setHold(root, 42, 'other', 'OP');
    expect(JSON.parse(readFileSync(holdsPath(root), 'utf8'))).toHaveProperty('NaN');
    expect(clearHold(root, 58257)).toBe(true);
    expect(readHolds(root)['58257']).toBeUndefined();
    expect(readHolds(root)['42']?.reason).toBe('other');
  } finally { console.warn = oldWarn; rmSync(root, { recursive: true, force: true }); }
});

test('equivalent duplicate holds never allow a weaker mark to hide DIRECTOR', () => {
  const root = mkdtempSync(join(tmpdir(), 'hold-collision-'));
  try {
    mkdirSync(join(root, 'land-graph'));
    writeFileSync(holdsPath(root), JSON.stringify({ '58257': { reason: 'weak', by: 'TC', at: 'a' }, '#58257': { reason: 'keep', by: 'DIRECTOR', at: 'b' } }));
    expect(readHolds(root)['58257']?.by).toBe('DIRECTOR');
    expect(() => setHold(root, 58257, 'replace', 'OP')).toThrow('only DIRECTOR');
    expect(clearHold(root, 58257, h => h.by !== 'DIRECTOR')).toBe(false);
    expect(readHoldFailClosed(holdsPath(root), 58257)).toBe('keep (by DIRECTOR)');
    expect(clearHold(root, 58257)).toBe(true);
    expect(readHolds(root)['58257']).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
