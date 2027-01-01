import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageSignals } from '../stage-slots/index.js';
import { readStageSignals, stageSignalsPath } from '../stage-slots/live.js';
import { fileDeskStore, jobKindOutcomes } from './index.js';
import { eventsSince, loadJobKinds, recordTestStageSignal } from './live.js';

test('the end of the event file holds every row asked for, whole, whatever the size of the first cut', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-events-')), file = join(root, 'events.jsonl');
  try {
    const at = (i: number) => new Date(1_797_000_000_000 + i * 1000);
    const rows = Array.from({ length: 9000 }, (_, i) => JSON.stringify({ at: at(i).toISOString(), i, why: '막힘'.repeat(i % 7) }));
    rows.splice(8950, 0, '{"at":"torn');
    writeFileSync(file, rows.join('\n') + '\n');
    const seen = (since: number, step: number) => eventsSince(file, since, step).split('\n').flatMap(l => { try { return [JSON.parse(l).i as number]; } catch { return []; } });
    for (const step of [64, 1000, 1 << 20]) for (const from of [0, 8920, 8949, 8950, 8999])
      expect(seen(+at(from), step).filter(i => i >= from)).toEqual(Array.from({ length: 9000 - from }, (_, k) => from + k));
    expect(seen(+at(8990), 64)).not.toContain(0); // the old rows are not read
    writeFileSync(file, '');
    expect(eventsSince(file, 0)).toBe('');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rows of a kind the reader never looks at are left out, a torn one is not', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-events-')), file = join(root, 'events.jsonl');
  try {
    const row = (i: number, ev: string) => JSON.stringify({ schema: 1, at: new Date(1_797_000_000_000 + i * 1000).toISOString(), ev, i, why: 'says "ev":"placement", 막힘' });
    const rows = Array.from({ length: 400 }, (_, i) => row(i, i % 4 ? 'placement' : i % 8 ? 'done' : 'failed'));
    rows.splice(200, 0, row(1, 'placement').slice(0, 90) + row(2, 'done'), row(3, 'placement').slice(0, 90)); // two torn rows: neither may vanish
    writeFileSync(file, rows.join('\n') + '\n');
    const whole = eventsSince(file, 0).split('\n'), isWhole = (l: string) => { try { JSON.parse(l); return true; } catch { return false; } };
    expect(whole).toEqual([...rows, '']);
    for (const step of [64, 1000, 1 << 20]) expect(eventsSince(file, 0, step, 'placement').split('\n'))
      .toEqual(whole.filter(l => !l || !isWhole(l) || JSON.parse(l).ev !== 'placement'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rows out of the order of their stamps give the same answer as the whole file', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-events-')), file = join(root, 'events.jsonl');
  try {
    const now = Date.parse('2026-12-12T00:00:00Z'), tick = 60_000, kinds = loadJobKinds();
    const span = kinds.desk.zeroSuccess!.windowMin;
    // one row a minute for a day; every third is appended by a slow pass, up to 50 minutes after its stamp
    const rows = Array.from({ length: 1440 }, (_, i) => ({ stamp: i, written: i % 3 ? i : i + (i * 7) % 50 }))
      .sort((a, b) => a.written - b.written)
      .map(({ stamp }) => JSON.stringify({ at: new Date(now - (1440 - stamp) * tick).toISOString(), ev: stamp % 2 ? 'failed' : 'done', rc: stamp % 2, kind: 'pregate-light', key: 'k' + stamp, attempt: 1, host: 'h' + stamp % 5 }));
    writeFileSync(file, rows.join('\n') + '\n');
    const tail = eventsSince(file, now - span * tick, 256);
    expect(tail.length).toBeLessThan(rows.join().length / 2);
    expect(jobKindOutcomes(tail, kinds, now, span)).toEqual(jobKindOutcomes(rows.join('\n'), kinds, now, span));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the stage signal counts a busy desk that sits behind rows of a slow pass', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-events-'));
  try {
    const now = Date.parse('2026-12-12T00:00:00Z'), tick = 60_000, pad = 'x'.repeat(1000);
    const row = (ago: number, ev: string, key: string) => JSON.stringify({ at: new Date(now - ago * tick).toISOString(), ev, key, pad });
    const bulk = (ago: number, mb: number) => Array.from({ length: mb * 1000 }, () => row(ago, 'launched', 'k'));
    // the first cut (1 MB from the end) starts inside the rows of the slow pass, which are older than the five minutes asked for
    const rows = [...bulk(600, 3), row(1, 'busy', 'pregate-light-a'), ...bulk(30, 2), row(1, 'busy', 'pregate-light-b')];
    mkdirSync(join(root, 'gate-desk'));
    writeFileSync(join(root, 'gate-desk', 'events.jsonl'), rows.join('\n') + '\n');
    const report = { at: new Date(now).toISOString(), reaped: [], launched: [], queued: {}, running: 0, room: { pregate: 2 }, refused: [] } as unknown as Parameters<typeof recordTestStageSignal>[1];
    expect(recordTestStageSignal(fileDeskStore(join(root, 'gate-desk'), () => now), report, root, now, 2)).toBe(true);
    expect(stageSignals(readStageSignals(stageSignalsPath(root)), 'test').at(-1)).toMatchObject({ refused: { 'desk-busy': 2 } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
