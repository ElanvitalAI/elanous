import { expect, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { resolveFacts } from '../../../kit/resource-facts/index.js';
import { loadHqGitOffloadPolicy } from '../../../kit/hq-git-offload/index.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git',
  ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();

test('SPOT-GITHUB-SHORT-READ-TOKEN | HQ pins a real spot batch to a one-hour read or a golden increment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-read-'));
  try {
    const repo = join(root, 'hq'), configPath = join(root, 'app.json');
    const url = loadHqGitOffloadPolicy()!.mirror_seed.forge_url!;
    const name = url.split('/').at(-1)!.slice(0, -4);
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    writeFileSync(configPath, JSON.stringify({ id: 1, installation_id: 2, pem }));
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'commit', '-qm', 'golden', '--allow-empty');
    const warm = git(repo, 'rev-parse', 'HEAD');
    const golden = hostPathAbsolute(hostPath('cache', { id: 'spot-golden' }), root);
    git(root, 'init', '-q', '-b', 'main', golden);
    git(golden, 'fetch', '-q', repo, 'main:refs/remotes/origin/main');
    git(golden, 'checkout', '-q', '--detach', warm);
    writeFileSync(join(repo, 'delta'), 'new content');
    git(repo, 'add', 'delta');
    git(repo, 'commit', '-qm', 'increment');
    const head = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'update-ref', 'refs/remotes/origin/main', head);
    const host = 'synthetic', now = new Date();
    const facts = resolveFacts({ now, ledger: null, policy: null, actors: [{
      id: 'host:' + host, kind: 'host', host, declaredState: 'active', state: 'active', reason: null,
      meta: { preemptible: true, factsAt: now.toISOString() },
    }] });
    const token = 'ghs_synthetic';
    const encoded = Buffer.from('x-access-token:' + token).toString('base64');
    writeFileSync(join(root, 'eln'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    // Substitute only the HTTPS peer. The SSH script, bare staging repo and local imports are real.
    writeFileSync(join(root, 'git'), `#!/bin/bash
set -eu
if [[ "$*" == *https://* && "$*" == *fetch* ]]; then
  touch "$TRACE"
  [[ "$TRACE" != *offline.trace ]] || exit 1
  test "$GIT_ALLOW_PROTOCOL" = https
  test "$GIT_CONFIG_KEY_0" = http.extraHeader
  test "$GIT_CONFIG_VALUE_0" = "Authorization: Basic ${encoded}"
  test "$*" = "-C $2 -c http.followRedirects=false -c credential.helper= fetch -q --no-tags ${url} ${head}:refs/heads/base"
  unset GIT_CONFIG_VALUE_0 GIT_CONFIG_KEY_0
  export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_COUNT=0
  exec "${Bun.which('git')}" -C "$2" fetch -q --no-tags "${repo}" "${head}:refs/heads/base"
fi
exec "${Bun.which('git')}" "$@"\n`, { mode: 0o700 });
    for (const mode of ['missing', 'read', 'write', 'long', 'wrong-repo', 'offline', 'union']) {
      const worker = join(root, mode), trace = worker + '.trace';
      const policy = loadFleetConductorPolicy();
      const requests: unknown[] = [], scripts: string[] = [];
      const remote = liveBatchRemote(url, 30_000, {
        repoDir: worker, policy: { ...policy, placement: { ...policy.placement, remoteRepo: worker } },
        spotApp: { configPath: mode === 'missing' || mode === 'union' ? configPath + '.missing' : configPath, now: () => +now,
          fetch(_url, _jwt, body) {
            requests.push(body);
            return { token, expires_at: new Date(+now + 3600_000 + Number(mode === 'long')).toISOString(),
              permissions: { contents: mode === 'write' ? 'write' : 'read', metadata: 'read' },
              repositories: [{ name: mode === 'wrong-repo' ? 'other' : name }] };
          } },
        exec(argv) {
          const script = argv.at(-1)!.replace('bash -lc ', 'bash -c ');
          scripts.push(script);
          return spawn('bash', ['-c', script], { env: { HOME: root, TMPDIR: root, TRACE: trace,
            PATH: root + ':' + process.env.PATH, GIT_ALLOW_PROTOCOL: 'file' } });
        },
        pin() { throw Error('reached capsule pin'); },
      }, { repo, facts, ...(mode === 'union' ? { harvestAtHq: true, implementBase: head } : { shipSpots: true }) });
      // A union takes readiness from the shared view and never asks this transport.
      if (mode !== 'union') expect(await remote.ready(host)).toBe(true);
      const result = await remote.run(host, { id: mode, goal: 'Implement the change' });
      expect(result.state === 'finished' && result.envelope.summary).toContain('reached capsule pin');
      expect(git(worker, 'show', head + ':delta')).toBe('new content');
      expect(git(worker, 'rev-parse', 'HEAD')).toBe(warm);
      expect(requests).toEqual(mode === 'missing' || mode === 'union' ? [] : [{ repositories: [name], permissions: { contents: 'read' } }]);
      expect(existsSync(trace)).toBe(mode === 'read' || mode === 'offline');
      expect(git(worker, 'config', 'remote.origin.pushurl')).toBe('disabled://gateway');
      expect(scripts.some(s => s.includes('base.bundle'))).toBe(mode !== 'read');
      const visible = scripts.join(' ') + JSON.stringify(result) + readFileSync(join(worker, '.git/config'), 'utf8');
      expect(visible).not.toContain(token);
      expect(visible).not.toContain(encoded);
      expect(git(repo, 'for-each-ref', 'refs/spot')).toBe('');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
