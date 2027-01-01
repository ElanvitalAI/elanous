// A start step asks first whether its commit is already there. Real git on folders of this test; a stand-in `git` in front counts and, for one server, hangs.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy } from './graph-nodes.js';
import { fleetMissionCheckoutScript } from './index.js';

function world(fetchSec = 60) {
  const root = mkdtempSync(join(tmpdir(), 'start-no-fetch-')), real = Bun.which('git')!, log = join(root, 'calls'), hang = join(root, 'hang'), left = join(root, 'left');
  const env = { ...process.env, HOME: join(root, 'home'), SSH_AUTH_SOCK: '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'none') };
  const git = (cwd: string, ...args: string[]) => { const r = spawnSync(real, args, { cwd, encoding: 'utf8', env }); if (r.status !== 0) throw Error(`${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  const remote = join(root, 'remote.git'), seed = join(root, 'seed'), bin = join(root, 'bin'); mkdirSync(join(root, 'home')); mkdirSync(bin);
  git(root, 'init', '-q', '--bare', '-b', 'main', remote); git(root, 'clone', '-q', remote, seed);
  const commit = (m: string) => { git(seed, '-c', 'user.name=x', '-c', 'user.email=x@localhost', 'commit', '-q', '--allow-empty', '-m', m); return git(seed, 'rev-parse', 'HEAD'); };
  const land = (m: string) => { git(seed, 'checkout', '-q', '-B', 'main'); const c = commit(m); git(seed, 'push', '-q', 'origin', 'main'); return c; };
  land('one');
  // the hanging fetch starts a helper of its own, as git does; the helper marks that it outlived its fetch
  writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$*" >> ${log}\ncase " $* " in *" fetch "*) if [ -e ${hang} ]; then (sleep 6; echo alive > ${left}) & wait; fi ;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
  const policy = loadFleetConductorPolicy(), repo = join(root, 'fleet');
  const p = { ...policy, missionDoor: { ...policy.missionDoor, fetchTimeoutSec: fetchSec }, placement: { ...policy.placement, remoteRepo: repo, repoUrl: remote } };
  let n = 0;
  const start = (pr: number | null) => {
    const w = join(root, `w${++n}`); mkdirSync(w); writeFileSync(log, '');
    const r = spawnSync('sh', ['-c', `w=${w}\n${fleetMissionCheckoutScript(p, pr, join(root, 'no-hq'))}`], { encoding: 'utf8', env: { ...env, PATH: `${bin}:${process.env.PATH}` } });
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    return { status: r.status, err: r.stderr, fetches: calls.filter(c => /(^| )fetch /u.test(c)).length, head: r.status === 0 ? git(join(w, 'tree'), 'rev-parse', 'HEAD') : null, tree: join(w, 'tree') };
  };
  /** HQ sends the objects, as it does before a body starts; no ref of main moves on the server. */
  const send = (sha: string) => git(seed, 'push', '-q', repo, `${sha}:refs/heads/sent/${sha.slice(0, 8)}`);
  return { root, seed, git, commit, land, start, send, hang, left, unlocked: () => !existsSync(`${repo}.checkout-lock`) };
}

test('main that HQ has sent is used without a fetch · main that is not there is fetched once · the newest main in both', () => {
  const w = world();
  try {
    expect(w.start(null).status).toBe(0);
    expect(w.start(null).fetches).toBe(0); // nothing new
    const sent = w.land('two'); w.send(sent);
    expect(w.start(null)).toMatchObject({ status: 0, fetches: 0, head: sent });
    const missing = w.land('three');
    expect(w.start(null)).toMatchObject({ status: 0, fetches: 1, head: missing });
  } finally { rmSync(w.root, { recursive: true, force: true }); }
}, 60_000); // not-policy: test bound for some dozens of local git calls

test('the same for the head of a PR: sent = no fetch, not sent = one, and the repair starts with it merged', () => {
  const w = world();
  try {
    expect(w.start(null).status).toBe(0);
    for (const [pr, sent] of [[7, true], [8, false]] as const) {
      w.git(w.seed, 'checkout', '-q', '-B', `pr${pr}`, 'main'); const head = w.commit(`pr ${pr}`);
      w.git(w.seed, 'push', '-q', 'origin', `HEAD:refs/pull/${pr}/head`); if (sent) w.send(head);
      const got = w.start(pr);
      expect({ status: got.status, fetches: got.fetches }).toEqual({ status: 0, fetches: sent ? 0 : 1 });
      expect(spawnSync('git', ['merge-base', '--is-ancestor', head, 'HEAD'], { cwd: got.tree }).status).toBe(0);
    }
  } finally { rmSync(w.root, { recursive: true, force: true }); }
}, 60_000); // not-policy: test bound for some dozens of local git calls

test('a fetch that does not end is ended with everything it started, is not tried again, and names the server', async () => {
  const w = world(1);
  try {
    expect(w.start(null).status).toBe(0);
    w.land('two'); writeFileSync(w.hang, '');
    const got = w.start(null);
    expect(got.status).toBe(82); expect(got.fetches).toBe(1); expect(got.err).toContain('mission workspace preparation failed: git did not finish a fetch in time');
    expect(w.unlocked()).toBe(true);
    await Bun.sleep(7_000); // not-policy: past the helper's own six seconds
    expect(existsSync(w.left)).toBe(false);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
}, 60_000); // not-policy: test bound for some dozens of local git calls
