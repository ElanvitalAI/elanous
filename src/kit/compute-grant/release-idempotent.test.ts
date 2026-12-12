// `eln grant release <grant>` for a code that is not (or no longer) on this device exits 0 — the desktop's Remove asks the daemon
// side after a chat turn may already have cleared it (CLASS-RELAY-REVOKE-FEEDBACK · 12-12 mba retest). Without a grant the old
// refusal stays. The real tree CLI, isolated config dir (test universe).
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../ux-sim/in-process-cli.js';

test('release of a named grant not on this device exits 0 · without a grant the refusal stays (exit 1)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grant-release-idem-'));
  try {
    const opts = { mode: 'spawn' as const, stateRoot: root, configRoot: root, allowPaths: [['grant', 'release']], env: { HOME: root } };
    const named = await simCli(['--config-dir', root, 'grant', 'release', 'grant_0123456789ab'], opts);
    expect(named.exitCode).toBe(0);
    expect(named.stdout).toContain('No class credit on this device.');
    const bare = await simCli(['--config-dir', root, 'grant', 'release'], opts);
    expect(bare.exitCode).toBe(1);
    expect(bare.stderr).toContain('No class credit on this device.');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
