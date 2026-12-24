import { afterEach, describe, expect, test } from 'bun:test';
import { assessRow, type Current, type Measurement, type Row } from './assessment.js';

const row: Row = { cell: 'A', id: 'C1', textHash: 'row-hash', scene: 'supervisors/A', parts: [{ text: 'counts processes', number: { op: 'lte', value: 100 } }, { text: 'reports result' }] };
const current: Current = { sceneFiles: { 'scene.ts': 's', 'dependency.ts': 'd' }, productFiles: { 'src/a.ts': 'p' } };
const record = (part: string): Measurement => ({ cell: 'A', row: 'C1', part, rowHash: 'row-hash', scene: 'supervisors/A', ...current, commit: 'head', patch: 'diff', firstRedLine: 'expected 100', greenSeeds: [1, 2, 3, 4, 5], without: 'red', number: { withFix: 100, withoutFix: 200 }, server: 'worker', time: '2026-12-23T11:47:00Z' });
const records = [record('counts processes'), record('reports result')];
const originalEnv = { ...process.env };
afterEach(() => { process.env = { ...originalEnv }; });

describe('row assessment (records authenticated by caller)', () => {
  test('requires every listed part', () => {
    expect(assessRow(row, current, records)).toEqual({ proven: true });
    expect(assessRow(row, current, records.slice(0, 1))).toEqual({ proven: false, row: 'C1', part: 'reports result', cause: 'no measurement' });
    expect(assessRow({ ...row, parts: [] }, current, records).proven).toBe(false);
  });
  test('rejects stale row, scene, imported scene and product hashes', () => {
    expect(assessRow({ ...row, textHash: 'new' }, current, records)).toMatchObject({ cause: 'row text changed' });
    expect(assessRow({ ...row, scene: 'supervisors/B' }, current, records)).toMatchObject({ cause: 'scene changed' });
    expect(assessRow(row, { ...current, sceneFiles: { 'scene.ts': 's', 'dependency.ts': 'new' } }, records)).toMatchObject({ cause: 'scene changed' });
    expect(assessRow(row, { ...current, productFiles: { 'src/a.ts': 'new' } }, records)).toMatchObject({ cause: 'product files changed' });
  });
  test('requires red, all five green seeds and actual counting across the boundary', () => {
    const first = records[0]!;
    expect(assessRow(row, current, [{ ...first, without: 'green' }, records[1]!])).toMatchObject({ cause: 'scene did not turn red' });
    expect(assessRow(row, current, [{ ...first, greenSeeds: [1, 2, 3, 4] }, records[1]!])).toMatchObject({ cause: 'green seeds 1..5 missing' });
    expect(assessRow(row, current, [{ ...first, number: undefined }, records[1]!])).toMatchObject({ cause: 'number not measured or promise not broken' });
    expect(assessRow(row, current, [{ ...first, number: { withFix: 100, withoutFix: 100 } }, records[1]!])).toMatchObject({ cause: 'number not measured or promise not broken' });
  });
  test('old records may remain when a valid new measurement exists', () => {
    expect(assessRow(row, current, [{ ...records[0]!, rowHash: 'old' }, ...records])).toEqual({ proven: true });
  });
  test('different parts can have different product files without skipping row checks', () => {
    const second = { ...records[1]!, productFiles: { 'src/b.ts': 'b' } };
    const byRecord = (r: Measurement): Current | null => r.part === second.part ? { ...current, productFiles: { 'src/b.ts': 'b' } } : current;
    expect(assessRow(row, byRecord, [records[0]!, second]).proven).toBe(true);
    expect(assessRow(row, r => r.part === second.part ? null : current, [records[0]!, second])).toMatchObject({ cause: 'current files unreadable' });
    expect(assessRow({ ...row, parts: [row.parts[0]!, row.parts[0]!] }, byRecord, [records[0]!, second])).toMatchObject({ cause: 'empty or duplicate part' });
  });
});
