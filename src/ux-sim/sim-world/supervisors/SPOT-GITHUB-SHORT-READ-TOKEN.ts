import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { resolveFacts } from '../../../kit/resource-facts/index.js';
import { loadHqGitOffloadPolicy } from '../../../kit/hq-git-offload/index.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { readSpotBase } from '../../../worker/spot-source.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

// Reuse the landed end-to-end proof: it injects six synthetic grant outcomes through
// liveBatchRemote, executes the actual source import, and prevents network access.
async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  try { await sourceBundleCheck(ctx.universeRoot); }
  catch (error) { return { ok: false, reason: 'source bundle check failed', diff: String(error) }; }
  const root = mkdtempSync(join(ctx.universeRoot, 'spot-read-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();
  const check = (condition: unknown, expected: string, observed: unknown) => {
    if (!condition) throw Error(`expected ${expected}; observed ${JSON.stringify(observed)}`);
  };
  try {
    const repo = join(root, 'hq'), worker = join(root, 'worker');
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'commit', '-qm', 'golden', '--allow-empty');
    const warm = git(repo, 'rev-parse', 'HEAD');
    git(root, 'clone', '-q', repo, worker);
    writeFileSync(join(repo, 'delta'), 'daily increment');
    git(repo, 'add', 'delta');
    git(repo, 'commit', '-qm', 'increment');
    const head = git(repo, 'rev-parse', 'HEAD');
    const url = loadHqGitOffloadPolicy()?.mirror_seed.forge_url;
    check(url, 'configured forge URL', url);
    const forge = url!;
    const name = forge.split('/').at(-1)!.slice(0, -4);
    const now = Date.parse('2026-01-01T00:00:00Z'), token = 'ghs_scene_token';
    const configPath = join(root, 'app.json');
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    writeFileSync(configPath, JSON.stringify({ id: 1, installation_id: 2, pem }));
    const requests: unknown[] = [], scripts: string[] = [];
    let githubReads = 0;
    // Replace only the network peer: validate the real fetch's header then serve the HQ commit locally.
    const wrapper = join(root, 'git');
    writeFileSync(wrapper, `#!/bin/bash
set -eu
if [[ "$*" == *https://* && "$*" == *fetch* ]]; then
  echo read >> "$TRACE"
  test "$GIT_ALLOW_PROTOCOL" = https
  test "$GIT_CONFIG_KEY_0" = http.extraHeader
  test "$GIT_CONFIG_VALUE_0" = 'Authorization: Basic ${Buffer.from('x-access-token:' + token).toString('base64')}'
  test "$*" = "-C $2 -c http.followRedirects=false -c credential.helper= fetch -q --no-tags ${forge} ${head}:refs/heads/base"
  unset GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0
  export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_COUNT=0
  exec '${Bun.which('git')}' -C "$2" fetch -q --no-tags '${repo}' '${head}:refs/heads/base'
fi
exec '${Bun.which('git')}' "$@"
`, { mode: 0o700 });
    const trace = join(root, 'reads');
    const open = (script: string) => {
      scripts.push(script);
      return spawn('bash', ['-c', script], { cwd: worker, env: { ...process.env, PATH: root + ':' + process.env.PATH, TRACE: trace, TMPDIR: root, GIT_ALLOW_PROTOCOL: 'file' } });
    };
    const app = { configPath, now: () => now, fetch(endpoint: string, _jwt: string, body?: unknown) {
      requests.push({ endpoint, body });
      return { token, expires_at: new Date(now + 3_600_000).toISOString(), permissions: { contents: 'read', metadata: 'read' }, repositories: [{ name }] };
    } };
    const installation = await readSpotBase(repo, forge, head, warm, open, 30_000, app);
    check(installation === 'installation', 'installation token fetch', installation);
    check(JSON.stringify(requests) === JSON.stringify([{ endpoint: 'https://api.github.com/app/installations/2/access_tokens', body: { repositories: [name], permissions: { contents: 'read' } } }]), 'one scoped read-only installation request', requests);
    githubReads = existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').length : 0;
    check(githubReads === 1, 'one authenticated GitHub read', githubReads);
    check(git(worker, 'show', head + ':delta') === 'daily increment', 'installation commit imported', head);
    // Recreate the worker with only the golden commit, not the earlier installation import.
    rmSync(worker, { recursive: true, force: true });
    git(root, 'init', '-q', worker);
    git(worker, 'fetch', '-q', repo, warm);
    scripts.length = 0;
    const missing = { configPath: join(root, 'missing-app.json') };
    const golden = await readSpotBase(repo, forge, warm, warm, open, 30_000, missing);
    check(golden === 'golden', 'golden source', golden);
    let bytes: number | undefined;
    const increment = await readSpotBase(repo, forge, head, warm, open, 30_000, missing, size => { bytes = size; });
    check(increment === 'increment', 'file increment source', increment);
    check(git(worker, 'show', head + ':delta') === 'daily increment', 'increment commit imported', head);
    check(bytes !== undefined && bytes > 0 && bytes <= 2_400_000, '1..2400000 increment bytes', bytes);
    const readsAfter = existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').length : 0;
    check(readsAfter === githubReads, 'zero GitHub reads without app', readsAfter - githubReads);
    check(scripts.length === 2 && scripts.every(s => !s.includes('https://')) && scripts[1]!.includes('GIT_ALLOW_PROTOCOL=file'), 'golden and file-only increment scripts', scripts);
    ctx.recorder.event('spot-read-source', { installation, golden, increment, bytes, githubReadsWithoutApp: readsAfter - githubReads });
    const proof = spawnSync(process.execPath, ['test', 'src/ux-sim/sim-world/supervisors/GOAL-SPOT-GITHUB-SHORT-READ-TOKEN-PROOF.test.ts'], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 45_000,
      env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    ctx.recorder.event('spot-github-short-read-token', { status: proof.status, timedOut: (proof.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' });
    if (proof.status !== 0) return { ok: false, reason: 'spot batch proof failed', diff: (proof.stderr || proof.stdout || String(proof.error)).slice(-6000) };
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: 'spot source promise failed', diff: String(error) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [{ id: 'SPOT-GITHUB-SHORT-READ-TOKEN', title: 'Spot source reads use a short scoped grant or golden increment', run }];

// Exercise the transport used by the shipped batch entry with a local SSH peer.
async function sourceBundleCheck(universe: string): Promise<void> {
  const root = join(universe, 'source-bundle-check');
  mkdirSync(root, { recursive: true });
  const previousTmp = process.env.TMPDIR;
  const entries: Array<{ bytes?: number; advisory?: number | null; oversized?: boolean | null }> = [];
  const unregister = debug.registerSink({ name: 'scene-source-bundle', emit(e) {
    if (e.category === 'spot-source' && e.event === 'bundle') entries.push(e.data as typeof entries[number]);
  } });
  const check = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();
  try {
    process.env.TMPDIR = root;
    const repo = join(root, 'hq');
    git(root, 'init', '-q', '-b', 'main', repo);
    // A nontrivial existing copy distinguishes an increment from a full bundle.
    writeFileSync(join(repo, 'old'), randomBytes(2_500_000));
    git(repo, 'add', 'old');
    git(repo, 'commit', '-qm', 'old copy', '--date=2024-01-01T00:00:00Z');
    const warm = git(repo, 'rev-parse', 'HEAD');
    const golden = hostPathAbsolute(hostPath('cache', { id: 'spot-golden' }), root);
    git(root, 'init', '-q', '-b', 'main', golden);
    git(golden, 'fetch', '-q', repo, 'main:refs/remotes/origin/main');
    git(golden, 'checkout', '-q', '--detach', warm);
    const now = new Date();
    const facts = resolveFacts({ now, ledger: null, policy: null, actors: [{ id: 'host:synthetic', kind: 'host', host: 'synthetic', declaredState: 'active', state: 'active', reason: null, meta: { preemptible: true, factsAt: now.toISOString() } }] });
    const url = loadHqGitOffloadPolicy()!.mirror_seed.forge_url!;
    writeFileSync(join(root, 'eln'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    writeFileSync(join(root, 'git'), `#!/bin/bash
if [[ "$*" == *https://* && "$*" == *fetch* ]]; then echo read >> "$TRACE"; exit 1; fi
exec "${Bun.which('git')}" "$@"
`, { mode: 0o700 });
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
          return spawn('bash', ['-c', script], { env: { HOME: root, TMPDIR: root, TRACE: trace, CAPTURE: capture, PATH: root + ':' + process.env.PATH, GIT_ALLOW_PROTOCOL: 'file' } as unknown as NodeJS.ProcessEnv });
        },
        pin() { throw Error('reached capsule pin'); },
      }, { repo, facts, shipSpots: true });
      check(await remote.ready('synthetic'), `${label}: worker not ready`);
      const result = await remote.run('synthetic', { id: label, goal: 'Implement the change' });
      check(result.state === 'finished' && result.envelope.summary.includes('reached capsule pin'), `${label}: import failed: ${JSON.stringify(result)}`);
      check(bundles === 1, `${label}: expected one bundle, got ${bundles}`);
      const bytes = existsSync(capture) ? readFileSync(capture).byteLength : 0;
      check(label === 'daily' ? bytes > 0 && bytes <= 2_400_000 : bytes > 2_400_000, `${label}: invalid bundle size ${bytes}`);
      check(requests === 0 && !existsSync(trace), `${label}: GitHub read attempted`);
      check(git(worker, 'rev-parse', head + '^{commit}') === head, `${label}: commit missing from worker`);
      check(entries.some(e => e.bytes === bytes && e.advisory === 2_400_000 && e.oversized === (label === 'oversized')), `${label}: size ${bytes} not logged: ${JSON.stringify(entries)}`);
    }
  } finally {
    unregister();
    if (previousTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTmp;
    rmSync(root, { recursive: true, force: true });
  }
}
