import { expect, spyOn, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { debug } from '../../../debug/log.js';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { resolveFacts } from '../../../kit/resource-facts/index.js';
import { loadHqGitOffloadPolicy } from '../../../kit/hq-git-offload/index.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import * as spotSource from '../../../worker/spot-source.js';

const SPOT_DAILY_BUNDLE_BYTES = spotSource.SPOT_DAILY_BUNDLE_BYTES;

const git = (cwd: string, ...args: string[]) => execFileSync('git',
  ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();

test('SPOT-GITHUB-SHORT-READ-TOKEN | HQ pins a real spot batch to a one-hour read or a golden increment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-read-'));
  const log: Array<{ bytes?: number; advisory?: number | null; oversized?: boolean | null }> = [];
  const unregister = debug.registerSink({ name: 'spot-size-proof', emit: e => {
    if (e.category === 'spot-source' && e.event === 'bundle') log.push(e.data as { bytes?: number; advisory?: number | null; oversized?: boolean | null });
  } });
  try {
    const repo = join(root, 'hq'), configPath = join(root, 'app.json');
    const url = loadHqGitOffloadPolicy()!.mirror_seed.forge_url!;
    const name = url.split('/').at(-1)!.slice(0, -4);
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    writeFileSync(configPath, JSON.stringify({ id: 1, installation_id: 2, pem }));
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'commit', '-qm', 'golden', '--allow-empty', '--date=2026-01-01T00:00:00Z');
    const warm = git(repo, 'rev-parse', 'HEAD');
    const golden = hostPathAbsolute(hostPath('cache', { id: 'spot-golden' }), root);
    git(root, 'init', '-q', '-b', 'main', golden);
    git(golden, 'fetch', '-q', repo, 'main:refs/remotes/origin/main');
    git(golden, 'checkout', '-q', '--detach', warm);
    writeFileSync(join(repo, 'delta'), 'new content');
    git(repo, 'add', 'delta');
    git(repo, 'commit', '-qm', 'increment', '--date=2026-01-02T00:00:00Z');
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
  echo read >> "$TRACE"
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
    for (const mode of ['missing', 'read', 'write', 'long', 'wrong-repo', 'offline', 'union', 'oversized']) {
      let target = head;
      if (mode === 'oversized') {
        writeFileSync(join(repo, 'large'), randomBytes(2_500_000));
        git(repo, 'add', 'large');
        git(repo, 'commit', '-qm', 'large increment', '--date=2026-01-02T00:00:00Z');
        target = git(repo, 'rev-parse', 'HEAD');
        git(repo, 'update-ref', 'refs/remotes/origin/main', target);
      }
      const worker = join(root, mode), trace = worker + '.trace';
      const policy = loadFleetConductorPolicy();
      const requests: unknown[] = [], scripts: string[] = [];
      const remote = liveBatchRemote(url, 30_000, {
        repoDir: worker, policy: { ...policy, placement: { ...policy.placement, remoteRepo: worker } },
        spotApp: { configPath: mode === 'missing' || mode === 'union' || mode === 'oversized' ? configPath + '.missing' : configPath, now: () => +now,
          fetch(_url, _jwt, body) {
            requests.push(body);
            return { token, expires_at: new Date(+now + 3600_000 + Number(mode === 'long')).toISOString(),
              permissions: { contents: mode === 'write' ? 'write' : 'read', metadata: 'read' },
              repositories: [{ name: mode === 'wrong-repo' ? 'other' : name }] };
          } },
        exec(argv) {
          const script = argv.at(-1)!.replace('bash -lc ', 'bash -c ');
          scripts.push(script);
          const child = spawn('bash', ['-c', script], { env: { HOME: root, TMPDIR: root, TRACE: trace,
            PATH: root + ':' + process.env.PATH, GIT_ALLOW_PROTOCOL: 'file' } });
          if (script.includes('cat > "$dir/base.bundle"')) {
            let bytes = 0;
            const write = child.stdin.write.bind(child.stdin);
            child.stdin.write = ((chunk: string | Uint8Array, ...args: unknown[]) => {
              bytes += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength;
              return (write as (...values: unknown[]) => boolean)(chunk, ...args);
            }) as typeof child.stdin.write;
            child.once('close', () => writeFileSync(worker + '.bundle-bytes', String(bytes)));
          }
          return child;
        },
        pin() { throw Error('reached capsule pin'); },
      }, { repo, facts, ...(mode === 'union' ? { harvestAtHq: true, implementBase: head } : { shipSpots: true }) });
      // A union takes readiness from the shared view and never asks this transport.
      if (mode !== 'union') expect(await remote.ready(host)).toBe(true);
      const result = await remote.run(host, { id: mode, goal: 'Implement the change' });
      if (mode === 'missing') {
        const bundles = scripts.filter(s => s.includes('cat > "$dir/base.bundle"')).length;
        const bytePath = worker + '.bundle-bytes';
        const bytes = existsSync(bytePath) ? Number(readFileSync(bytePath, 'utf8')) : NaN;
        const reads = existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').length : 0;
        if (reads !== 0) throw Error(`expected 0 GitHub reads; observed ${reads}`);
        if (bundles !== 1) throw Error(`expected 1 bundle; observed ${bundles}`);
        if (!Number.isFinite(bytes) || bytes <= 0 || bytes > 2_400_000)
          throw Error(`expected 1..2400000 bundle bytes; observed ${bytes}`);
        if (!log.some(item => item.bytes === bytes && item.advisory === 2_400_000 && item.oversized === false))
          throw Error(`expected normal bundle log with ${bytes} bytes; observed ${JSON.stringify(log)}`);
        const received = result.state === 'finished' && result.envelope.summary.includes('reached capsule pin');
        if (!received) throw Error(`expected server to receive bundle; observed ${JSON.stringify(result)}`);
      }
      expect(result.state === 'finished' && result.envelope.summary).toContain('reached capsule pin');
      expect(git(worker, 'show', target + ':delta')).toBe('new content');
      if (mode === 'oversized') {
        const bytes = Number(readFileSync(worker + '.bundle-bytes', 'utf8'));
        if (bytes <= 2_400_000) throw Error(`expected oversized bundle >2400000 bytes; observed ${bytes}`);
        const entry = log.find(item => item.bytes === bytes && item.advisory === 2_400_000 && item.oversized === true);
        if (!entry) throw Error(`expected oversized log with ${bytes} bytes; observed ${JSON.stringify(log)}`);
        if (existsSync(trace)) throw Error('expected 0 GitHub reads for oversized bundle; observed at least 1');
        if (git(worker, 'rev-parse', target + ':large') !== git(repo, 'rev-parse', target + ':large'))
          throw Error('expected oversized content on server; observed different object');
      }
      expect(git(worker, 'rev-parse', 'HEAD')).toBe(warm);
      expect(requests).toEqual(mode === 'missing' || mode === 'union' || mode === 'oversized' ? [] : [{ repositories: [name], permissions: { contents: 'read' } }]);
      expect(existsSync(trace)).toBe(mode === 'read' || mode === 'offline');
      expect(git(worker, 'config', 'remote.origin.pushurl')).toBe('disabled://gateway');
      expect(scripts.some(s => s.includes('base.bundle'))).toBe(mode !== 'read');
      const visible = scripts.join(' ') + JSON.stringify(result) + readFileSync(join(worker, '.git/config'), 'utf8');
      expect(visible).not.toContain(token);
      expect(visible).not.toContain(encoded);
      expect(git(repo, 'for-each-ref', 'refs/spot')).toBe('');
    }
  } finally { unregister(); rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('SPOT-GITHUB-SHORT-READ-TOKEN | daily and oversized bundle bytes reach the worker and are logged', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-size-'));
  const log = spyOn(debug, 'log');
  try {
    const repo = join(root, 'hq');
    git(root, 'init', '-q', '-b', 'main', repo);
    writeFileSync(join(repo, 'golden-content'), randomBytes(2_500_000));
    git(repo, 'add', 'golden-content');
    git(repo, 'commit', '-qm', 'golden', '--date=2024-01-01T00:00:00Z');
    const warm = git(repo, 'rev-parse', 'HEAD');
    const golden = hostPathAbsolute(hostPath('cache', { id: 'spot-golden' }), root);
    git(root, 'init', '-q', '-b', 'main', golden);
    git(golden, 'fetch', '-q', repo, 'main:refs/remotes/origin/main');
    git(golden, 'checkout', '-q', '--detach', warm);
    const now = new Date();
    const facts = resolveFacts({ now, ledger: null, policy: null, actors: [{ id: 'host:synthetic', kind: 'host', host: 'synthetic', declaredState: 'active', state: 'active', reason: null, meta: { preemptible: true, factsAt: now.toISOString() } }] });
    const url = loadHqGitOffloadPolicy()!.mirror_seed.forge_url!;
    writeFileSync(join(root, 'eln'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    writeFileSync(join(root, 'git'), `#!/bin/bash\nif [[ "$*" == *https://* && "$*" == *fetch* ]]; then echo github >> "$TRACE"; exit 1; fi\nexec "${Bun.which('git')}" "$@"\n`, { mode: 0o700 });
    for (const [label, size] of [['daily', 500_000], ['oversized', 2_500_000]] as const) {
      writeFileSync(join(repo, 'delta'), randomBytes(size));
      git(repo, 'add', 'delta');
      git(repo, 'commit', '-qm', label, '--date=2024-01-02T00:00:00Z');
      const head = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'update-ref', 'refs/remotes/origin/main', head);
      const worker = join(root, label), trace = worker + '.trace', capture = worker + '.bundle';
      const policy = loadFleetConductorPolicy();
      let requests = 0, bundles = 0;
      const remote = liveBatchRemote(url, 30_000, {
        repoDir: worker, policy: { ...policy, placement: { ...policy.placement, remoteRepo: worker } },
        spotApp: { configPath: join(root, 'missing-app'), fetch() { requests++; throw Error('unexpected GitHub request'); } },
        exec(argv) {
          let script = argv.at(-1)!.replace('bash -lc ', 'bash -c ');
          if (script.includes('cat > "$dir/base.bundle"')) {
            bundles++;
            script = script.replace('cat > "$dir/base.bundle"', 'tee "$CAPTURE" > "$dir/base.bundle"');
          }
          return spawn('bash', ['-c', script], { env: { HOME: root, TMPDIR: root, TRACE: trace, CAPTURE: capture, PATH: root + ':' + process.env.PATH, GIT_ALLOW_PROTOCOL: 'file' } });
        },
        pin() { throw Error('reached capsule pin'); },
      }, { repo, facts, shipSpots: true });
      const ready = await remote.ready('synthetic');
      expect(ready, `${label}: expected worker ready true, observed ${ready}`).toBe(true);
      const result = await remote.run('synthetic', { id: label, goal: 'Implement the change' });
      expect(result.state === 'finished' && result.envelope.summary, `${label}: expected successful import, observed ${JSON.stringify(result)}`).toContain('reached capsule pin');
      expect(bundles, `${label}: expected 1 bundle, observed ${bundles}`).toBe(1);
      const bytes = readFileSync(capture).byteLength;
      expect(SPOT_DAILY_BUNDLE_BYTES, `expected policy 2400000 bytes, observed ${SPOT_DAILY_BUNDLE_BYTES}`).toBe(2_400_000);
      if (label === 'daily') expect(bytes, `daily: expected <= ${SPOT_DAILY_BUNDLE_BYTES} bytes, observed ${bytes}`).toBeLessThanOrEqual(SPOT_DAILY_BUNDLE_BYTES);
      else expect(bytes, `oversized: expected > ${SPOT_DAILY_BUNDLE_BYTES} bytes, observed ${bytes}`).toBeGreaterThan(SPOT_DAILY_BUNDLE_BYTES);
      const githubReads = requests + (existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').length : 0);
      expect(githubReads, `${label}: expected 0 GitHub requests, observed ${githubReads}`).toBe(0);
      const imported = git(worker, 'rev-parse', head + '^{commit}');
      expect(imported, `${label}: expected imported ${head}, observed ${imported}`).toBe(head);
      const entry = [...log.mock.calls].reverse().find(([category, event, data]) => category === 'fleet-batch' && event === 'spot-source' && (data as { base?: string })?.base === head);
      const logged = entry?.[2] as { bundleBytes?: number; bundlePolicyBytes?: number; bundleOverPolicy?: boolean } | undefined;
      expect(logged?.bundleBytes, `${label}: expected log bundleBytes ${bytes}, observed ${JSON.stringify(logged)}`).toBe(bytes);
      expect(logged?.bundlePolicyBytes, `${label}: expected log policy ${SPOT_DAILY_BUNDLE_BYTES}, observed ${JSON.stringify(logged)}`).toBe(SPOT_DAILY_BUNDLE_BYTES);
      expect(logged?.bundleOverPolicy, `${label}: expected log over-policy ${label === 'oversized'}, observed ${JSON.stringify(logged)}`).toBe(label === 'oversized');
    }
  } finally { log.mockRestore(); rmSync(root, { recursive: true, force: true }); }
}, 60_000);
