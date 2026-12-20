import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearCompositionHold, compositionHoldPath, readCompositionHold, setCompositionHold } from './composition-hold.js';

test('composition hold: set → held · expiry → none · rm → none · always bounded', () => {
  const dir = mkdtempSync(join(tmpdir(), 'comp-hold-')); const f = compositionHoldPath(join(dir, 'hq-lane.queue'));
  try {
    expect(f.endsWith('hq-lane.queue.composition-hold.json')).toBe(true);
    expect(readCompositionHold(f, 1000)).toBeNull();
    const h = setCompositionHold(f, { reason: ' OP look ', minutes: 5, by: 'OP' }, 1_000_000); // 출처: #47397 — fixture hold length, inside the 1..max_minutes bound
    expect(h).toMatchObject({ reason: 'OP look', by: 'OP', until: new Date(1_000_000 + 300_000).toISOString() });
    expect(readCompositionHold(f, 1_000_000 + 299_999)?.reason).toBe('OP look');
    expect(readCompositionHold(f, 1_000_000 + 300_000)).toBeNull();           // until passed = resumed by itself
    expect(clearCompositionHold(f)).toBe(true); expect(existsSync(f)).toBe(false);
    expect(clearCompositionHold(f)).toBe(false);
    for (const minutes of [0, -1, 1.5, 1441, NaN]) expect(() => setCompositionHold(f, { reason: 'x', minutes, by: 'OP' })).toThrow('--minutes');
    expect(() => setCompositionHold(f, { reason: '  ', minutes: 5, by: 'OP' })).toThrow('reason'); // 출처: #47397 — fixture hold length, inside the 1..max_minutes bound
    expect(existsSync(f)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('composition hold: a hand-edited invalid file throws instead of reporting no hold', () => {
  const dir = mkdtempSync(join(tmpdir(), 'comp-hold-bad-')); const f = join(dir, 'q.composition-hold.json');
  try {
    for (const bad of ['{not json', '{}', JSON.stringify({ reason: 'no end' }), JSON.stringify({ reason: '', until: new Date(9e12).toISOString() }), JSON.stringify({ reason: 'x', until: 'soon' })]) {
      writeFileSync(f, bad);
      expect(() => readCompositionHold(f, 1)).toThrow('invalid composition hold file');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
