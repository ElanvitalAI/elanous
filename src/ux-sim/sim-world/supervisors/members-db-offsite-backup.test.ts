import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simCli } from '../../in-process-cli.js';

test('supervisors/MEMBERS-DB-OFFSITE-BACKUP runs real backup, restore, and CLI in isolated universe', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-member-offsite-'));
  try {
    const pack = parse(readFileSync('src/ux-sim/worlds/packs/supervisors/members-db-offsite-backup.yaml', 'utf8')) as { scenarios: { id: string }[] };
    expect(pack.scenarios.map(row => row.id)).toContain('MEMBERS-DB-OFFSITE-BACKUP');
    for (const seed of [1, 2, 3]) {
      const result = await simCli(['--config-dir', dir, 'sim', 'world', 'run', 'supervisors', '--only', 'MEMBERS-DB-OFFSITE-BACKUP', '--seed', String(seed), '--run-id', `MEMBERS-DB-OFFSITE-BACKUP-${seed}`],
        { mode: 'spawn', stateRoot: dir, configRoot: dir, allowPaths: [['sim', 'world', 'run']], timeoutMs: 90_000 });
      expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120_000);
