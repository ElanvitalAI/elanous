import { runBoardScene } from '../../ux-sim/sim-world/land/smart-merge-at-board.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { droppedMainLines, expectMergeAccounted, takeProbeSlot } from './body.js';
import { mergeRegistry } from '../../kit/smart-merge/registry-merge.js';

test('only the exact expect registry merge accounts for a reformatted branch record', () => {
  const path = 'src/ux-sim/worlds/expect/example.json';
  const base = '{"schema":1,"entries":{}}';
  const own = '{"schema":1,"entries":{"pr":{"expect":"green"}}}';
  const main = '{"schema":1,"entries":{"main":{"expect":"green"}}}';
  const merged = mergeRegistry(path, base, own, main);
  if (!merged.ok) throw Error('expected structural merge');
  expect(JSON.parse(merged.text)).toEqual({ schema: 1, entries: { main: { expect: 'green' }, pr: { expect: 'green' } } });
  expect(expectMergeAccounted(path, base, own, main, merged.text)).toBe(true);
  expect(expectMergeAccounted(path, base, own, main, main)).toBe(false);
  expect(expectMergeAccounted(path, base, own, main, '')).toBe(false);
  expect(expectMergeAccounted('elsewhere.json', base, own, main, merged.text)).toBe(false);
  expect(expectMergeAccounted(path, 'broken', own, main, merged.text)).toBe(false);
});

const base = ['// header', 'const a = 1;', 'const need = old;', ''].join('\n');
const ours = ['// header', 'const a = 1;', 'const need = pr;', ''].join('\n');
const theirs = ['// header', '// main note', 'const a = 1;', 'const need = main;', 'const extra = main;', ''].join('\n');

test('a resolution that keeps both sides drops nothing of main', () => {
  const out = ['// header', '// main note', 'const a = 1;', 'const need = pr;', 'const need2 = main;', 'const need = main;', 'const extra = main;', ''].join('\n');
  expect(droppedMainLines(base, ours, theirs, out)).toEqual([]);
});

test('main lines missing from the resolution are reported (live #42378 shape: header comment and body lines dropped)', () => {
  const out = ['// header', 'const a = 1;', 'const need = pr;', ''].join('\n');
  expect(droppedMainLines(base, ours, theirs, out).sort()).toEqual(['// main note', 'const extra = main;', 'const need = main;'].sort());
});

test('a line the PR itself removed from base may be gone', () => {
  const b2 = ['x();', 'y();', ''].join('\n'); const o2 = ['y();', ''].join('\n'); const t2 = ['x();', 'y();', 'z();', ''].join('\n');
  expect(droppedMainLines(b2, o2, t2, ['y();', 'z();', ''].join('\n'))).toEqual([]);
});

test('SMART-MERGE-SKIP-LLM-LATCH (Terra #43820 r1–r3): half-open probes ≥ probe_every_min apart across concurrent runs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'probe-slot-'));
  try {
    const t0 = Date.parse('2026-12-07T10:00:00Z'); const every = 30 * 60_000;
    expect(takeProbeSlot(dir, 'llm-low-success', '#1', t0, every)).toBe(true);
    expect(takeProbeSlot(dir, 'llm-low-success', '#2', t0 + 1000, every)).toBe(false); // the concurrent run keeps the skip
    expect(takeProbeSlot(dir, 'known-low-success', '#2', t0 + 1000, every)).toBe(true); // per rule
    expect(takeProbeSlot(dir, 'llm-low-success', '#3', t0 + every - 1, every)).toBe(false); // no edge: measured from the last probe
    expect(takeProbeSlot(dir, 'llm-low-success', '#4', t0 + every, every)).toBe(true);
    // a run holding the mutex (deciding now) → the other run does not probe
    mkdirSync(join(dir, 'probe-llm-low-success.lk'));
    expect(takeProbeSlot(dir, 'llm-low-success', '#5', t0 + 3 * every, every)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const seed of [1, 2, 3]) {
  test(`SMART-MERGE-AT-BOARD seed ${seed}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'smart-merge-board-'));
    try {
      expect(await runBoardScene(root, seed)).toEqual({
        headUnchanged: true, patchMeasured: true, composed: true, tamperRejected: true,
        semanticRejected: true, staleRejected: true, cleanCarComposed: true, unpatchedLandingHeld: true, legacyPush: true,
      });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
}
