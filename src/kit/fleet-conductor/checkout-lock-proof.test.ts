import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { constants, cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simCli } from '../../ux-sim/in-process-cli.js';

// W4: run the real scene and focused test, then remove the BSD recovery in an isolated copy.
test('checkout proof is green and detects the removed portable recovery', async () => {
  const root = resolve(import.meta.dir, '../../..');
  const copy = mkdtempSync(join(tmpdir(), 'fleet-checkout-proof-'));
  try {
    for (const entry of readdirSync(root)) {
      const from = join(root, entry), to = join(copy, entry);
      if (entry === 'src' || entry === 'bin') cpSync(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true });
      else symlinkSync(from, to);
    }
    const run = (args: string[]) => spawnSync(process.execPath, args, {
      cwd: copy, encoding: 'utf8', env: { ...process.env, ELANOUS_SERVICE_FILE: '0', ELANOUS_REPO_ROOT: copy },
      // source: 내부 문서 `SIMKIT` — bound each real proof execution.
      timeout: 120_000,
    });
    const focused = run(['test', 'src/kit/fleet-conductor/checkout-race-lock.test.ts']);
    expect(focused.status).toBe(0);
    expect(focused.stderr).toContain('0 fail');
    const green = await simCli(['sim', 'run', 'supervisors/GOAL-CASE-REPAIR-CA5F533A-23324-1-PROOF', '--cell', 'CASE-REPAIR-CA5F533A-23324-1'], {
      allowPaths: [['sim', 'run']], stateRoot: join(copy, 'cli-state'), mode: 'spawn',
      entrypoint: join(copy, 'bin', 'elanous.mjs'), cwd: copy,
      // source: 내부 문서 `SIMKIT` — bound the real CLI scene run.
      timeoutMs: 120_000,
    });
    expect(green.exitCode).toBe(0);
    expect(green.stdout).toContain('pass 5/5');
    const file = join(copy, 'src/kit/fleet-conductor/index.ts');
    const source = readFileSync(file, 'utf8');
    const repair = '|| fleet_mtime=$(stat -f %m "$fleet_lock" 2>/dev/null) ';
    expect(source.split(repair)).toHaveLength(2);
    writeFileSync(file, source.replace(repair, ''));
    // Run the same SimKit kernel inline with an explicit sourceRoot: sandbox workers may resolve their installed source instead.
    const red = run(['-e', `
      import { runSimWorlds } from './src/ux-sim/sim-world/kernel.ts';
      const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-CASE-REPAIR-CA5F533A-23324-1-PROOF', stateRoot: ${JSON.stringify(join(copy, 'state'))}, sourceRoot: ${JSON.stringify(copy)}, runId: 'removed-repair', expectBaseFile: null, isolate: 'inline' });
      console.log(JSON.stringify(result.scenarios));
      if (!result.ok) process.exitCode = 1;
    `]);
    if (red.status !== 1) throw new Error(`removed repair did not turn the scene red: ${red.status}\n${red.stdout}\n${red.stderr}`);
    expect(red.stdout + red.stderr).toContain('dead old checkout lock must recover with BSD commands');
    expect([focused.status, focused.stderr.includes('0 fail'), green.exitCode, green.stdout.includes('pass 5/5'), red.status, red.stdout.includes('dead old checkout lock must recover with BSD commands')]).toEqual([0, true, 0, true, 1, true]);
    console.log(`Focused checkout test: ${focused.stderr.trim().split('\n').slice(-3).join(' | ')}`);
    console.log(`SimKit green: ${green.stdout.split('\n')[0]}`);
    console.log(`SimKit without BSD recovery: ${red.stdout.trim()}`);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
// source: 내부 문서 `SIMKIT` — allow the bounded subprocesses and isolated copy to finish.
}, 300_000);
