// Focused proof for MEMBER-DEVICE-BIND (train «no-focused-stage» 12-10: the PR shipped the scene module ⊕ pack ⊕ expect but no test file, so
// the land graph saw an empty focused set on a code PR). Runs the real scene through the sim CLI door in an isolated universe.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simCli } from '../../in-process-cli.js';

test('supervisors pack registers MEMBER-DEVICE-BIND as green', () => {
  const pack = parse(readFileSync('src/ux-sim/worlds/packs/supervisors/member-device-bind.yaml', 'utf8')) as { scenarios: { id: string }[] };
  expect(pack.scenarios.map((s) => s.id)).toContain('MEMBER-DEVICE-BIND');
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/member-device-bind.json', 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(table.entries['supervisors/MEMBER-DEVICE-BIND']?.expect).toBe('green');
});

test('supervisors/MEMBER-DEVICE-BIND passes in an isolated test universe', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scene-member-device-bind-'));
  try {
    const result = await simCli(['--config-dir', dir, 'sim', 'world', 'run', 'supervisors', '--only', 'MEMBER-DEVICE-BIND', '--seed', '1', '--run-id', 'MEMBER-DEVICE-BIND-1'],
      { mode: 'spawn', stateRoot: dir, configRoot: dir, allowPaths: [['sim', 'world', 'run']], timeoutMs: 90_000 });
    expect(result.exitCode).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
