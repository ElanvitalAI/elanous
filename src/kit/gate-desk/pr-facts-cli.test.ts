import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simCli } from '../../ux-sim/in-process-cli.js';
import { butlerHome } from '../../judge-butler/memory.js';
import { makeInputFp, prFactsJobParams, prFactsPolicyHash, readVerifiedEnvelope } from '../pr-facts/envelope.js';
import { deskRoot, loadJobKinds } from './live.js';
import { dispatchOnce, fileDeskStore, type Job } from './index.js';

test('tree job CLI submits, runs and collects PR facts in an isolated universe', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'pr-facts-cli-'));
  try {
    const tree = resolve(import.meta.dir, '../../..');
    const root = join(tmp, 'config');
    const repo = join(tmp, 'checkout');
    const fakeHome = join(tmp, 'home');
    const shims = join(tmp, 'bin');
    for (const d of [root, repo, join(fakeHome, 'elanous-hq'), join(repo, 'graphs/policies'), shims]) mkdirSync(d, { recursive: true });
    for (const file of ['judging.yaml', 'judge-standards.yaml']) cpSync(join(tree, 'graphs/policies', file), join(repo, 'graphs/policies', file));
    symlinkSync(repo, join(fakeHome, 'elanous-hq/repo.git'));
    const env = { ...process.env, HOME: fakeHome, ELANOUS_STATE_DIR: root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    const run = (argv: string[], cwd = tree, e = env) => {
      const p = Bun.spawnSync(argv, { cwd, env: e, stdout: 'pipe', stderr: 'pipe' });
      if (p.exitCode !== 0) throw new Error(`${argv.slice(0, 4).join(' ')}: ${p.stderr.toString()}`);
      return p.stdout.toString().trim();
    };
    const git = (...argv: string[]) => run(['git', ...argv], repo);
    git('init', '-q');
    // PR facts requires a GitHub repository identity even when transport is stubbed.
    git('remote', 'add', 'upstream', 'https://github.com/fixture-owner/fixture-repo.git');
    git('config', 'user.name', 'PR facts fixture');
    git('config', 'user.email', 'fixture@example.invalid');
    git('commit', '-qm', 'Base', '--allow-empty');
    const base = git('rev-parse', 'HEAD');
    git('switch', '-qc', 'fixture');
    writeFileSync(join(repo, 'fixture.txt'), 'A merged change\n');
    git('add', 'fixture.txt');
    git('commit', '-qm', 'Fixture PR');
    const head = git('rev-parse', 'HEAD');
    git('switch', '--detach', base);
    git('merge', '--squash', 'fixture');
    git('commit', '-qm', 'Land fixture (#42)');
    const main = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', main);
    const input = { pr: 42, head, old: base, build: main, main, policyHash: prFactsPolicyHash(repo) };
    const params = prFactsJobParams(input);
    // Stub transport at the process boundary. The worker measures a real squash-merged PR with real Git.
    writeFileSync(join(shims, 'git'), '#!/bin/sh\n[ "$1" = push ] && exit 0\nexec "$FIXTURE_GIT" "$@"\n', { mode: 0o755 });
    writeFileSync(join(shims, 'ssh'), `#!/bin/sh
cat >/dev/null
cd "$FIXTURE_REPO" || exit 1
"$FIXTURE_BUN" "$FIXTURE_WORKER" "$FIXTURE_PARAMS"
rc=$?
printf '\\n__GATE_REMOTE_RC=%s\\n' "$rc" >&2
`, { mode: 0o755 });
    const cliEnv = { ...env, PATH: `${shims}:${process.env.PATH}`, FIXTURE_GIT: Bun.which('git')!,
      FIXTURE_BUN: process.execPath, FIXTURE_REPO: repo, FIXTURE_PARAMS: JSON.stringify(params),
      FIXTURE_WORKER: join(tree, 'src/kit/pr-facts/worker.ts') };
    const cli = async (...argv: string[]) => {
      const r = await simCli(['--config-dir', root, 'job', ...argv, '--json'], {
        mode: 'spawn', injectTestFlag: false, stateRoot: root, cwd: tree, env: cliEnv, allowPaths: [['job']],
      });
      if (r.exitCode !== 0) throw new Error(r.stderr || r.stdout);
      return JSON.parse(r.stdout);
    };
    const job: Job = await cli('submit', '--kind', 'pr-facts', '--by', 'OP', ...Object.entries(params).flatMap(([k, v]) => ['--param', `${k}=${v}`]));
    expect((await cli('status', job.key))[0]?.status).toBe('queued');
    const store = fileDeskStore(deskRoot(root));
    dispatchOnce(store, loadJobKinds(), {
      nowMs: Date.now(), runnerHost: 'fixture-controller', room: () => [{ host: 'fixture-worker', free: 1 }],
      registryHosts: () => new Set(['fixture-worker']), alive: () => true, kill: () => {}, launch: () => process.pid,
    });
    const done: Job = await cli('run', job.key);
    expect(done.status).toBe('done');
    expect((await cli('collect', '--by', 'OP')).map((j: Job) => j.key)).toEqual([job.key]);
    const envelope = JSON.parse(readFileSync(done.result!.receiptPath!, 'utf8'));
    expect(envelope.inputFp).toBe(makeInputFp(input));
    expect(envelope.reasons.length).toBeGreaterThan(0);
    expect(envelope.result.receiptDelta.valid).toBe(false);
    expect(readVerifiedEnvelope(butlerHome(root), input)).toEqual({ status: 'hit', envelope });
    console.log('JUDGE-FRESH-FACTS-SERIAL U1', JSON.stringify({ submitted: job.status, collected: done.status, inputFp: envelope.inputFp, reasons: envelope.reasons.length }));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}, 30_000);
