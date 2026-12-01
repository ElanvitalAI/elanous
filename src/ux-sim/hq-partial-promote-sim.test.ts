import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHqPartialPromoteSimulation } from './hq-partial-promote-sim.js';

// CEO 12-01 «본부 휴지기 정식»: planned partial promotion → mail · cells · landings on the standby → handback → tier-1 return.
for (const seed of [1, 2, 3, 4, 5]) {
  test(`seed ${seed}: formal HQ rest keeps every write, never two writers, and returns tier 1 home`, () => {
    const root = mkdtempSync(join(tmpdir(), `hq-partial-${seed}-`));
    try {
      const result = runHqPartialPromoteSimulation(join(root, 'world'), seed);
      console.log(`HQ_PARTIAL_SIM seed=${seed} written=${result.written} lost=${result.lost.length} doubleWrites=${result.doubleWrites} `
        + `standbyAfterRelease=${result.standbyWritesAfterRelease} ms=${Object.entries(result.phases).map(([k, v]) => `${k}:${Math.round(v)}`).join(',')}`);
      expect(result.failures).toEqual([]);
      expect(result.lost).toEqual([]);
      expect(result.doubleWrites).toBe(0);
      expect(result.standbyWritesAfterRelease).toBe(0);
      expect(result.steps.promote).toEqual(expect.arrayContaining(['④ mirror freshness:done', '⑦ acquire new lease:done', '⑧ promotion ② mirror freshness:done',
        '⑧ promotion ③ copy to promotion universe:done', '⑨ final fence:done']));
      expect(result.steps.handback).toEqual(expect.arrayContaining(['⑥ release old lease:done', '⑥ return sync:done', '⑦ acquire new lease:done', '⑨ final fence:done']));
      expect(result.steps.handback.indexOf('⑥ return sync:done')).toBe(result.steps.handback.indexOf('⑥ release old lease:done') + 1);
      expect(result.pass).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
}

test('a stale mirror (older than 30 minutes) stops the planned promotion before the home HQ releases its lease', () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-partial-stale-'));
  try {
    const result = runHqPartialPromoteSimulation(join(root, 'world'), 1, { mirrorAgeSeconds: 3600 });
    expect(result.pass).toBe(false);
    expect(result.steps.promote).toContain('④ mirror freshness:failed');
    expect(result.steps.promote.some((step) => step.startsWith('⑥ release'))).toBe(false);
    expect(result.failures.join(' ')).toContain('mirror too old');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
