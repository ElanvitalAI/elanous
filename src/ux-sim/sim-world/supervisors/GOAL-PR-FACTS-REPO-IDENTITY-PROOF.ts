import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { runOnRemote, type GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import { liveDeskStore, loadJobKinds, runPrFactsJob } from '../../../kit/gate-desk/live.js';
import { makeInputFp, prFactsJobInput, prFactsJobParams } from '../../../kit/pr-facts/envelope.js';
import { submit, finish, isInfraOutcome, type Job } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic GitHub/SSH boundaries, real submit/prepare/script/result entry points.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd): n/a.
const sha = 'a'.repeat(40);
const params = prFactsJobParams({ pr: 1, head: sha, old: null, build: sha, main: sha, policyHash: 'b'.repeat(64), factsToken: 'c'.repeat(64) });
const inputFp = makeInputFp(prFactsJobInput(params)!);

function fixture(root: string) {
  const dir = mkdtempSync(join(root, 'repo-identity-'));
  const checkout = join(dir, 'checkout');
  const bin = join(dir, 'bin');
  mkdirSync(checkout); mkdirSync(bin);
  const git = gitAt(checkout);
  git(['init', '-q']);
  git([...SMART_MERGE_IDENTITY, 'commit', '--allow-empty', '-qm', 'fixture']);
  git(['remote', 'add', 'origin', join(dir, 'mirror.git')]);
  // gh fails exactly as the mirror-origin incident does when no explicit identity arrives.
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\n[ -n "$GH_REPO" ] || exit 4\nprintf "%s" "$GH_REPO"\n', { mode: 0o755 });
  const calls: string[] = [];
  const runner = (upstream: string): GateRemoteRunner => ({
    local(_cmd, args, cwd) {
      if (args[0] === 'config') return { rc: 0, stdout: cwd === '/submit' ? '/recorded-mirror' : upstream, stderr: '' };
      return { rc: 0, stdout: args[0] === 'cat-file' ? 'commit' : sha, stderr: '' };
    },
    ssh(host, script) {
      calls.push(host);
      if (script.includes('synthetic-secret') || script.includes('?token=private')) throw new Error('Credential leaked into job script');
      // Execute the emitted job environment in a real checkout with a local mirror origin.
      // Inject the worker's external gh call at the transport boundary; no network or credentials.
      const line = script.split('\n').find(l => l.includes('ELANOUS_GATE_REMOTE_CHILD=1 '))!;
      const prefix = line.slice(0, line.indexOf('ELANOUS_GATE_REMOTE_CHILD=1 ') + 'ELANOUS_GATE_REMOTE_CHILD=1 '.length);
      const worker = join(dir, 'collect.ts');
      writeFileSync(worker, `
import { runGhCliWithResultAsync } from ${JSON.stringify(resolve(import.meta.dir, '../../../git-fs/gh-cli.ts'))};
import { collectFleetFacts } from ${JSON.stringify(resolve(import.meta.dir, '../../../kit/pr-facts/fleet.ts'))};
import { batchMeta } from ${JSON.stringify(resolve(import.meta.dir, '../../../kit/pr-facts/meta-batch.ts'))};
const head = ${JSON.stringify(sha)};
const query = async () => {
  const gh = await runGhCliWithResultAsync(['api', 'graphql'], { cwd: process.cwd(), singleAttempt: true });
  if (!gh.ok) throw new Error('Repository unresolved');
  return { p1: { number: 1, headRefOid: head, baseRefOid: head, state: 'MERGED', title: gh.stdout.toString(),
    body: '', headRefName: 'change', baseRefName: 'main', reviewDecision: 'APPROVED', labels: { nodes: [] },
    changedFiles: 1, additions: 1, deletions: 0, files: { nodes: [{ path: 'proof.txt' }], pageInfo: { hasNextPage: false } } } };
};
const metadata = (cwd, prs) => batchMeta(cwd, prs, {}, 1, 1, Infinity, query, { size: 1, calls: 1 });
const signing = await collectFleetFacts(1, head, { receipt: null, older: null, security: [], review: null, terra: null, postLand: false },
  process.cwd(), metadata, { ownChange: () => '+proof', paths: () => ['proof.txt'], delta: () => null });
console.log(['--- PR-FACTS BEGIN ---', JSON.stringify({ inputFp: ${JSON.stringify(inputFp)},
  reasons: [signing.meta.title], result: { ownChangeOk: true, ownScenes: [], diffScenes: [], signing } }), '--- PR-FACTS END ---'].join('\\n'));
`);
      const r = spawnSync('sh', ['-c', prefix + '"$BUN" "$WORKER"'], { cwd: checkout, encoding: 'utf8',
        env: { NODE_ENV: 'test', PATH: `${bin}:${process.env.PATH}`, GH_REPO: '', W: dir, BUN: process.execPath, WORKER: worker } });
      if (r.status !== 0) throw new Error(r.stderr);
      return { rc: 0, stdout: r.stdout, stderr: `${r.stderr}\n__GATE_REMOTE_RC=${r.status}\n` };
    },
  });
  const job = { kind: 'pr-facts', params, host: 'sim-body', key: 'sim-facts', attempt: 1 } as Job;
  const run = (upstream: string, kind = 'pr-facts') => runPrFactsJob(job, (commit, argv) => runOnRemote({
    repo: '/submit', host: job.host!, mirror: '/mirror.git', commit, requireRepositoryIdentity: true, box: null, // the ssh stand-in runs the job line alone
    argv: kind === 'land-facts' ? ['bun', 'src/land-graph/decide-facts-worker.ts', '{}'] : argv,
  }, runner(upstream)));
  return { dir, run, calls };
}

const scenes = [
  ['GOAL-PR-FACTS-REPO-IDENTITY-PROOF', 'Mirror origin transports canonical identity to facts and sibling jobs', (f: ReturnType<typeof fixture>) => {
    for (const kind of ['pr-facts', 'land-facts']) {
      const out = f.run('https://user:synthetic-secret@github.com/sim-owner/first.git?token=private', kind);
      if (!('envelope' in out) || out.envelope.reasons[0] !== 'sim-owner/first') return false;
    }
    return f.calls.length === 2;
  }],
  ['PR-FACTS-REPO-IDENTITY-MISSING', 'L2: missing identity refuses before SSH without retry', (f: ReturnType<typeof fixture>) => {
    const out = f.run('');
    if (!('why' in out) || out.why !== 'repository-identity-missing' || !('failed' in out) || out.failed !== true || f.calls.length) return false;
    const store = liveDeskStore(f.dir), kinds = loadJobKinds(), now = Date.now();
    const ask = { kind: 'pr-facts', by: 'JUDGE-BUTLER', params };
    const job = submit(store, kinds, ask, now).job;
    store.write({ ...job, status: 'running' });
    const done = finish(store, job.key, job.attempt, out, now)!;
    if (isInfraOutcome(done)) return false;
    for (let i = 1; i <= 3; i++) {
      const again = submit(store, kinds, ask, now + i);
      if (again.requeued || again.job.attempt !== job.attempt || again.job.status !== 'failed') return false;
    }
    const repaired = submit(store, kinds, { ...ask, params: { ...params, infra_retry: 'identity-repaired' } }, now + 4);
    return repaired.requeued && repaired.job.attempt === job.attempt + 1;
  }],
  ['PR-FACTS-REPO-IDENTITY-TWO-UPSTREAMS', 'L2: interleaved upstreams on one body stay job scoped', (f: ReturnType<typeof fixture>) => {
    for (const slug of ['sim-owner/first', 'another-owner/second', 'sim-owner/first']) {
      const out = f.run(`git@github.com:${slug}.git`);
      if (!('envelope' in out) || out.envelope.reasons[0] !== slug) return false;
    }
    return new Set(f.calls).size === 1 && f.calls.length === 3;
  }],
] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map<SimWorldScenario>(([id, title, check]) => ({
  id, title,
  async run(ctx) {
    const f = fixture(ctx.universeRoot);
    try {
      const ok = check(f);
      ctx.recorder.event('remote.repository-identity', { scene: id, ok, executions: f.calls.length });
      return ok ? { ok: true } : { ok: false, diff: 'Repository identity transport/refusal mismatch' };
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  },
}));
