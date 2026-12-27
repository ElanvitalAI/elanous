import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runOpsValuesLedgerDoors } from './OPS-VALUES-LEDGER-DOORS.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

test('synthetic operator events exercise ledger doors and reader', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ops-ledger-doors-'));
  const previous = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  const outer = join(root, 'outer-config');
  setElanousConfigDir(outer, 'flag');
  try {
    const result = await runOpsValuesLedgerDoors(root);
    expect(result.rejected).toBe(7);
    expect(result.cli.claudeHands).toBe(2);
    expect(result.rows).toBe(2);
    expect(getElanousConfigDirOverride()).toBe(outer);
    expect(getElanousConfigDirOverrideSource()).toBe('flag');
  } finally {
    if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, source);
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
