// FLEET-CHECKOUT-RACE-LOCK: five missions bootstrapping on one host at once all get their own worktree (12-21: 106 «checkout-race»
// drops in 3 h — «cannot lock ref refs/remotes/origin/main» · «invalid reference: FETCH_HEAD» on the one shared fleet checkout).
import { expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy } from './graph-nodes.js';
import { fleetMissionCheckoutScript } from './index.js';

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

test('concurrent mission bootstraps on one fleet checkout all succeed and release the host lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-race-'));
  try {
    const seed = join(root, 'seed'); mkdirSync(seed);
    git(seed, 'init', '-q', '-b', 'main');
    git(seed, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'seed');
    const remote = join(root, 'remote.git');
    git(root, 'clone', '-q', '--bare', seed, remote);
    git(root, '--git-dir', remote, 'update-ref', 'refs/pull/7/head', git(seed, 'rev-parse', 'HEAD'));
    const policy = loadFleetConductorPolicy();
    const p = { ...policy, placement: { ...policy.placement, remoteRepo: join(root, 'fleet-checkout'), repoUrl: remote } };
    const home = join(root, 'home'); mkdirSync(home);
    const runs = [0, 1, 2, 3, 4].map(i => new Promise<number>(res => {
      const w = join(root, `w${i}`); mkdirSync(w);
      const script = `w=${JSON.stringify(w)}\n${fleetMissionCheckoutScript(p, i % 2 ? 7 : null, join(root, 'no-hq'))}\ngit rev-parse --is-inside-work-tree >/dev/null`;
      const c = spawn('sh', ['-c', script], { env: { ...process.env, HOME: home, SSH_AUTH_SOCK: '' }, stdio: 'ignore' });
      c.on('exit', code => res(code ?? 1));
    }));
    expect(await Promise.all(runs)).toEqual([0, 0, 0, 0, 0]);
    for (const i of [0, 1, 2, 3, 4]) expect(existsSync(join(root, `w${i}`, 'tree', '.git'))).toBe(true);
    expect(existsSync(join(root, 'fleet-checkout.checkout-lock'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
