import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runOffice } from '../../../land-graph/win-office.js';
import { officeFixture } from './win-virtual-office-clones.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './REBUILD-PR-63889-PROOF.js';

test('both the original and recovery disk proof resolve to executable scenes', () => {
  const ids = ['REBUILD-PR-63889-PROOF', 'GOAL-FU-RECOVERY-68BC83DE5012288482BB-22263-PROOF'];
  const rows = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios;
  for (const id of ids) {
    expect(rows.some(row => row.id === id)).toBe(true);
    expect(simWorldScenarios.some(scene => scene.id === id && typeof scene.run === 'function')).toBe(true);
  }
});

// source: 내부 문서 `SIMKIT`
test('both disk scenes pass in both engines for all five seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-disk-scenes-'));
  try {
    for (const id of ['REBUILD-PR-63889-PROOF', 'GOAL-FU-RECOVERY-68BC83DE5012288482BB-22263-PROOF']) {
      for (const seed of [1, 2, 3, 4, 5]) {
        const result = await runSimWorlds({ stateRoot: join(root, id, String(seed)), runId: `disk-${id}-${seed}`, worldId: 'supervisors', only: id, seed, engine: 'both', isolate: 'inline', expectBaseFile: null });
        expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
        expect(result.ok).toBe(true);
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('office refuses low or unknown disk, admits above the policy edge, and rechecks add', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-disk-'));
  try {
    const fixture = officeFixture(root, 'happy');
    // source: graphs/policies/office-fanout.yaml (pace.diskLowPct)
    for (const value of [0, 10, null, NaN, -1, 101]) {
      fixture.d.diskFreePct = () => value;
      const expected = value === 0 || value === 10 ? 'Insufficient carrier free disk space' : 'Carrier free disk space is unknown';
      await expect(runOffice('up', 'sim-carrier', 3, fixture.d)).rejects.toThrow(expected);
      expect(fixture.calls.filter(call => call[0] === 'clone')).toHaveLength(0);
    }
    for (const value of [0, 0]) {
      fixture.d.diskFreePct = () => value;
      await expect(runOffice('up', 'sim-carrier', 3, fixture.d)).rejects.toThrow('Insufficient carrier free disk space');
      expect(fixture.calls.filter(call => call[0] === 'clone')).toHaveLength(0);
    }
    fixture.d.diskFreePct = () => { throw Error('probe failed'); };
    await expect(runOffice('up', 'sim-carrier', 3, fixture.d)).rejects.toThrow('Carrier free disk space is unknown');
    fixture.d.diskFreePct = () => 11;
    await runOffice('up', 'sim-carrier', 3, fixture.d);
    expect(fixture.calls.filter(call => call[0] === 'clone')).toHaveLength(3);
    fixture.d.diskFreePct = () => 0;
    await expect(runOffice('add', 'sim-carrier', undefined, fixture.d)).rejects.toThrow('Insufficient carrier free disk space');
    expect(fixture.calls.filter(call => call[0] === 'clone')).toHaveLength(3);
    await runOffice('down', 'sim-carrier', undefined, fixture.d);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
