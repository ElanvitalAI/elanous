import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './case-repair-2d227344-19086-1-rest-w5.js';
import { runSimWorlds } from '../kernel.js';

const SCENARIO_ID = 'CASE-REPAIR-2D227344-19086-1-REST-W5';

test('proof scene exercises critique-run.sh through the real execution path and matches pack/expect', async () => {
  const root = mkdtempSync(join(tmpdir(), 'case-repair-w5-'));
  try {
    const repo = join(import.meta.dir, '../../../..');
    const pack = readFileSync(join(repo, 'src/ux-sim/worlds/packs/supervisors/case-repair-2d227344-19086-1-rest-w5.yaml'), 'utf8');
    const expected = JSON.parse(readFileSync(join(repo, 'src/ux-sim/worlds/expect/supervisors/case-repair-2d227344-19086-1-rest-w5.json'), 'utf8'));
    expect(pack).toContain(`id: ${SCENARIO_ID}`);
    expect(expected.entries[`supervisors/${SCENARIO_ID}`].expect).toBe('green');

    const events: Array<{ name: string; data: unknown }> = [];
    const result = await simWorldScenarios[0]!.run({
      universeRoot: root,
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([
      {
        name: 'critique-run-rc-preserved',
        data: {
          suspiciousGreenRc: 0,
          cleanFailureRc: 3,
          cleanPassRc: 0,
          noArgsRc: 2,
        },
      },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('proof scene runs through both SimKit world engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'case-repair-w5-world-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'case-repair-w5-proof',
      worldId: 'supervisors',
      only: SCENARIO_ID,
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);

test('removing the rc-preservation repair causes the critique-run check to fail', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-repair-w5-red-'));
  try {
    const repo = join(import.meta.dir, '../../../..');
    const original = readFileSync(join(repo, 'scripts/webclone/loop/critique-run.sh'), 'utf8');
    expect(original).toContain('exit $CMD_RC');
    const brokenScript = join(root, 'critique-run.sh');
    writeFileSync(brokenScript, original.replace('exit $CMD_RC', 'exit $CRIT_RC'));
    chmodSync(brokenScript, 0o755);

    const suspiciousGreen = spawnSync('zsh', [
      brokenScript,
      'sh',
      '-c',
      "printf '%s\\n' '✅ index.html   0칸 통과'; exit 0",
    ], {
      cwd: root,
      env: { ...process.env, ELANOUS_REPO: repo },
      encoding: 'utf8',
    });
    expect(suspiciousGreen.status).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
