// FLEET-CHECKOUT-RACE-LOCK: five missions bootstrapping on one host at once all get their own worktree (12-21: 106 «checkout-race»
// drops in 3 h — «cannot lock ref refs/remotes/origin/main» · «invalid reference: FETCH_HEAD» on the one shared fleet checkout).
import { expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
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

// 12-22 minim5: the forwarded agent died with the launching ssh, so the rewrite to SSH refused every lazy fetch («Permission denied
// (publickey)») while the host's own HTTPS login worked. The next launches hit the index.lock that checkout still held.
async function checkout(httpsWorks: boolean, agent = true) {
  const root = mkdtempSync(join(tmpdir(), 'fl-https-'));
  const sock = join(root, 'agent.sock'); const server = createServer(); await new Promise<void>(r => server.listen(sock, r));
  try {
    const seed = join(root, 'seed'); mkdirSync(seed);
    git(seed, 'init', '-q', '-b', 'main');
    git(seed, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'seed');
    const remote = join(root, 'repo.git'); git(root, 'clone', '-q', '--bare', seed, remote);
    const sshLog = join(root, 'ssh.log'); const ssh = join(root, 'ssh.sh');
    writeFileSync(ssh, `echo called >> ${sshLog}\nexec git-upload-pack ${remote}\n`);
    const policy = loadFleetConductorPolicy();
    const p = { ...policy, placement: { ...policy.placement, remoteRepo: join(root, 'fleet-checkout'), repoUrl: 'https://github.com/acme/repo.git' } };
    const w = join(root, 'w'); mkdirSync(w); const home = join(root, 'home'); mkdirSync(home);
    const script = `w=${JSON.stringify(w)}\n${fleetMissionCheckoutScript(p, null, join(root, 'no-hq'))}\ngit rev-parse HEAD`;
    const { GH_TOKEN: _g, GITHUB_TOKEN: _h, ...env } = process.env;
    // «HTTPS» is a local path here: reachable or not, never the network.
    const r = spawnSync('sh', ['-c', script], { encoding: 'utf8', env: { ...env, HOME: home, SSH_AUTH_SOCK: agent ? sock : '',
      GIT_CONFIG_NOSYSTEM: '1', GIT_SSH_COMMAND: `sh ${ssh}`, GIT_SSH_VARIANT: 'simple', GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.${httpsWorks ? root : join(root, 'gone')}/.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/acme/' } });
    return { ok: r.status === 0 && r.stdout.trim() === git(seed, 'rev-parse', 'HEAD'), ssh: existsSync(sshLog) ? readFileSync(sshLog, 'utf8').trim().split('\n').length : 0, err: r.stderr };
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
}

test('a host whose own HTTPS login works never moves to the forwarded agent', async () => {
  expect(await checkout(true)).toMatchObject({ ok: true, ssh: 0 });
});

test('a host without an HTTPS login still checks out through the agent', async () => {
  const r = await checkout(false);
  expect(r.ok).toBe(true);
  expect(r.ssh).toBeGreaterThan(0);
});

test('neither login: the checkout fails and names itself', async () => {
  const r = await checkout(false, false);
  expect(r).toMatchObject({ ok: false, ssh: 0 });
  expect(r.err).toContain('fleet checkout:');
});

// 12-23 07:21 minim5: a program outside the conductor's lock fetched into the same repository while this launch fetched.
async function racedLaunch(races: number) {
  const root = mkdtempSync(join(tmpdir(), 'fl-moved-'));
  try {
    const seed = join(root, 'seed'), remote = join(root, 'remote.git'), fleet = join(root, 'fleet-checkout'), bin = join(root, 'bin'), w = join(root, 'w'), left = join(root, 'left');
    for (const x of [seed, bin, w]) mkdirSync(x);
    const commit = (m: string) => { git(seed, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', m); git(seed, 'push', '-q', remote, 'main'); return git(seed, 'rev-parse', 'HEAD'); };
    git(seed, 'init', '-q', '-b', 'main'); git(root, 'init', '-q', '--bare', remote);
    commit('one'); git(root, 'clone', '-q', remote, fleet); commit('two');
    writeFileSync(left, String(races));
    // the words git prints when the other program's fetch won, that many times
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh
n=$(cat ${left}); case "$*" in *refs/remotes/origin/main*) if [ "$n" -gt 0 ]; then echo $((n-1)) > ${left}
  echo "error: cannot lock ref 'refs/remotes/origin/main': is at ca667681 but expected 86393e48" >&2; exit 1; fi;; esac
exec ${real} "$@"
`, { mode: 0o755 });
    const policy = loadFleetConductorPolicy();
    const p = { ...policy, placement: { ...policy.placement, remoteRepo: fleet, repoUrl: remote } };
    const r = spawnSync('sh', ['-c', `w=${JSON.stringify(w)}\n${fleetMissionCheckoutScript(p, null, join(root, 'no-hq'))}\ngit rev-parse HEAD`],
      { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: root, SSH_AUTH_SOCK: '' } });
    return { status: r.status, atMain: r.stdout.trim() === git(seed, 'rev-parse', 'HEAD'), err: r.stderr, locked: existsSync(`${fleet}.checkout-lock`) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('a launch whose fetch lost to another program fetches again and starts on the newest main', async () => {
  expect(await racedLaunch(2)).toMatchObject({ status: 0, atMain: true, locked: false });
});

test('a fetch that never passes still ends the launch by its own name and frees the lock', async () => {
  const r = await racedLaunch(99);
  expect(r).toMatchObject({ status: 82, locked: false });
  expect(r.err).toContain('could not move to origin/main');
});
