import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';

test('standby mirror scene runs both seeds through SimKit', async () => {
  const home = mkdtempSync(join(tmpdir(), 'standby-two-seeds-'));
  try {
    const result = await simCli(['sim', 'run', 'graph/STANDBY-DRILL-ASKS-THE-ONE-WITH-THE-MIRROR', '--cell', 'STANDBY-DRILL-ASKS-THE-ONE-WITH-THE-MIRROR', '--seeds', '1..2'], { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 60_000, env: { HOME: home } });
    const output = result.stdout + result.stderr;
    expect(result.exitCode, output).toBe(0);
    expect(output).toContain('1 scene × 2 seed (both) · pass 2/2');
    expect(output).toContain('PASS STANDBY-DRILL-ASKS-THE-ONE-WITH-THE-MIRROR seed 1');
    expect(output).toContain('PASS STANDBY-DRILL-ASKS-THE-ONE-WITH-THE-MIRROR seed 2');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 90_000);
