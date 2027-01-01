import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runChain, sceneCases } from './capsule-e2e-chain.js';

// HQ's own steps (the push of a repair head) run with the home of whoever runs the scene. Each case therefore runs in a child of
// its own whose home is an empty folder of the test, and the test says that the scene left nothing in it. Only that child gets the
// other home; this process keeps its own. On 2027-01-01 four machines held ~/trace and ~/commit from this scene: its git hooks wrote to "$HOME".
const runnerHome = process.env.SCENE_RUNNER_HOME;

for (const name of sceneCases(true)) test(name + ' capsule through placement and harvest', async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()),'chain-'));
  try {
    if (runnerHome) { await runChain(root, console.info, name); return; }
    const home = join(root, 'runner-home');
    mkdirSync(home);
    const child = spawnSync(process.execPath, ['test', '--timeout=60000', '--test-name-pattern', '^' + name + ' capsule through', import.meta.path], {
      cwd: join(import.meta.dir, '../../../..'), encoding: 'utf8', env: { ...process.env, HOME: home, SCENE_RUNNER_HOME: home } });
    const said = child.stderr || child.stdout;
    if (child.status !== 0) throw new Error('the scene failed in its child: ' + said.slice(-3000));
    expect(child.stderr).toContain('1 pass');
    for (const left of ['trace', 'commit', 'receipt', 'heap', 'walk']) expect([left, existsSync(join(home, left))]).toEqual([left, false]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 150000);
