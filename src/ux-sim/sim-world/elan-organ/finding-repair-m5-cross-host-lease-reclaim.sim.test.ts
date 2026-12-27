import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { runSimKit } from '../../simkit/run.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

test.each([1, 2, 3])('FINDING-REPAIR-M5-CROSS-HOST-LEASE-RECLAIM seed %i', async seed => {
  const root = mkdtempSync(join(tmpdir(), 'finding-repair-cross-host-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'elan-organ', only: 'FINDING-REPAIR-M5-CROSS-HOST-LEASE-RECLAIM', engine: 'both', seed,
      runId: 'finding-repair', stateRoot: root, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('SimKit isolated config-dir is restored and the live ledger stays in the scene universe', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'finding-repair-simkit-'));
  const previous = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  const caller = join(parent, 'caller');
  setElanousConfigDir(caller, 'flag');
  try {
    const result = await runSimKit({ ref: 'elan-organ/FINDING-REPAIR-M5-CROSS-HOST-LEASE-RECLAIM', seeds: [1, 2, 3],
      engine: 'both', isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true },
      parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
    expect(getElanousConfigDirOverride()).toBe(caller);
    expect(getElanousConfigDirOverrideSource()).toBe('flag');
  } finally {
    if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, previousSource);
    rmSync(parent, { recursive: true, force: true });
  }
}, 300_000);
