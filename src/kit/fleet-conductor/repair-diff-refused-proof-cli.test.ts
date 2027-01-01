import { expect, test } from 'bun:test';
import { simCli } from '../../ux-sim/in-process-cli.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scene = 'supervisors/GOAL-FU-RECOVERY-E4713D6CEE1547275513-19972-PROOF';
const cell = 'FU-RECOVERY-E4713D6CEE1547275513-19972';

test('the proof CLI exits green and its expectation is green', async () => {
  const expectation = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-fu-recovery-e4713d6cee1547275513-19972-proof.json', 'utf8'));
  const home = mkdtempSync(join(tmpdir(), 'proof-cli-home-'));
  try {
    const result = await simCli(['sim', 'run', scene, '--cell', cell], { mode: 'spawn', stateRoot: join(home, 'state'), injectTestFlag: false, allowPaths: [['sim', 'run']], env: { HOME: home }, timeoutMs: 120_000 });
    const output = result.stdout;
    expect(expectation.entries[scene].expect).toBe('green');
    if (result.exitCode !== 0) throw new Error(`sim exited ${result.exitCode}: ${output} ${result.stderr.toString()}`);
    expect(result.exitCode).toBe(0);
    expect(output).toContain(`GREEN supervisors:${scene}`);
    expect(output).toContain('pass 5/5');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 150_000);

test('the focused regression runs with zero failures', () => {
  const result = Bun.spawnSync(['bun', 'test', 'src/kit/fleet-conductor/repair-diff-refused-harvest.test.ts'], { stdout: 'pipe', stderr: 'pipe', timeout: 60_000 });
  const output = result.stdout.toString() + result.stderr.toString();
  expect(result.exitCode).toBe(0);
  expect(output).toContain('3 pass');
  expect(output).toContain('0 fail');
}, 90_000);
