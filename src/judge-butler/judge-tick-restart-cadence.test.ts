import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { restartCadence } from '../ux-sim/sim-world/ops/judge-butler-e4-nocommand-stall-2.js';

test('journaled judge ticks stay within 15 minutes across registry and file-memory restarts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-cadence-'));
  try {
    const { fires, reports, reopened, last } = await restartCadence(root);
    expect(fires.length).toBeGreaterThanOrEqual(4); // 출처: #43795 — four dispatches in the 31-minute restart fixture.
    expect(Date.parse(fires[0]!)).toBeLessThan(Date.parse('2026-11-27T02:16:00Z'));
    expect(Date.parse(fires.at(-1)!)).toBeGreaterThanOrEqual(Date.parse('2026-11-27T02:16:00Z'));
    expect(reports.map(r => r.at)).toEqual(fires);
    expect(reopened).toEqual([null, ...fires.slice(0, -1)]);
    expect(last).toBe(fires.at(-1)!);
    for (let i = 1; i < fires.length; i++) {
      const gap = Date.parse(fires[i]!) - Date.parse(fires[i - 1]!);
      expect(gap).toBeGreaterThan(0); // 출처: #43795 — distinct consecutive ticks.
      expect(gap).toBeLessThanOrEqual(900_000); // 출처: #43795 JUDGE-BUTLER-E4-NOCOMMAND-STALL-2 — 15 minutes in milliseconds.
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
