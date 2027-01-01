import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveFacts } from '../../kit/resource-facts/facts.js';
import { loadHostTagSchema } from '../../kit/resource-facts/host-tags.js';
import { createTrainCheck } from './check.js';
import { runLandTrain } from './body.js';
import { loadLandTrainPolicyFile, ratchetPool, type LivePaths } from './live.js';
import { parseLandTrainPolicy, type Car } from './plan.js';

// Load the actual pre-repair source, with its other imports resolved to the checkout.
// The temporary tree is removed even if the assertion fails.
test('recorded disagreement: main stalls on hung red host while repaired train lands', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-main-replay-'));
  const repo = resolve(import.meta.dir, '../../..');
  const oldNow = Date.now;
  try {
    const mirror = join(root, 'repo');
    mkdirSync(join(mirror, 'src/land-graph/train'), { recursive: true });
    for (const name of readdirSync(repo)) if (name !== 'src' && name !== '.git') symlinkSync(join(repo, name), join(mirror, name));
    for (const name of readdirSync(join(repo, 'src'))) if (name !== 'land-graph') symlinkSync(join(repo, 'src', name), join(mirror, 'src', name));
    for (const name of readdirSync(join(repo, 'src/land-graph'))) if (name !== 'train') symlinkSync(join(repo, 'src/land-graph', name), join(mirror, 'src/land-graph', name));
    for (const name of readdirSync(join(repo, 'src/land-graph/train'))) if (name !== 'live.ts') symlinkSync(join(repo, 'src/land-graph/train', name), join(mirror, 'src/land-graph/train', name));
    const source = execFileSync('git', ['show', 'ed7e2ced6bf6de828bd7cbdac6ac0b5029799877:src/land-graph/train/live.ts'], { cwd: repo, encoding: 'utf8' });
    writeFileSync(join(mirror, 'src/land-graph/train/live.ts'), source);
    const baseline = (await import(join(mirror, 'src/land-graph/train/live.ts'))).ratchetPool as typeof ratchetPool;
    const at = '2026-12-23T11:09:25.148Z';
    const now = Date.parse(at) + 1000;
    Date.now = () => now;
    const main = '1a3e25a7b51c95b0119e4e5be18ac704e14ece77';
    const head = '03ac785cd6969992c4574d794fd51ec2dbe2f0c1';
    const carsKey = JSON.stringify([[49475, head]]);
    const ledgerFile = join(root, 'train.jsonl');
    // Durations are the historical readings, not limits used by the test.
    const recordedDurations = [179, 104];
    const recordedTimeout = 1800;
    writeFileSync(ledgerFile, [
      { at: '2026-12-23T11:07:37.629Z', event: 'train.shard-attempt', shard: 'ratchet', host: 'aws3', sec: recordedDurations[0], rc: 0, verdict: 'green', carsKey, timeoutSec: recordedTimeout, main },
      { at, event: 'train.shard-attempt', shard: 'ratchet', host: 'aws11', sec: recordedDurations[1], rc: 1, verdict: 'red', carsKey, timeoutSec: recordedTimeout, main },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    const paths = { stateRoot: root, ledgerFile, tools: root, repo: root } as LivePaths;
    const hosts = Object.fromEntries(['aaa', 'aws3', 'aws11'].map(host => [host, { roles: ['gate'], health: 'healthy' }]));
    const facts = resolveFacts({ actors: null, ledger: null, policy: { hosts } as never, tagSchema: loadHostTagSchema() });
    const base = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const policy = { ...base, check: { ...base.check, shards: ['ratchet' as const], avoidHosts: [], hostUnmeasuredBench: { after: 2, windowMin: 45 } } };
    const car: Car = { pr: 49476, head: 'b'.repeat(40), files: ['src/other.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green' };
    async function replay(pool: typeof ratchetPool, name: string, observeStall: boolean) {
      const used: string[] = [];
      let markStarted!: () => void;
      let release!: () => void;
      const started = new Promise<void>(resolve => { markStarted = resolve; });
      const blocked = new Promise<void>(resolve => { release = resolve; });
      let landed = false;
      const check = createTrainCheck({ now: () => now, ledger: () => {}, check: async () => { throw Error('unexpected'); }, shards: {
        pool: async () => [{ host: 'aws11', spot: false }, { host: 'aws3', spot: false }],
        ratchetPool: cars => pool(paths, policy, cars, facts.hosts, ['aws11', 'aws3']),
        run: async (_, host) => {
          used.push(host.host);
          if (host.host === 'aws11') { markStarted(); await blocked; }
          return { verdict: 'green', detail: 'passed' };
        },
      } }, policy);
      const run = runLandTrain([car], { now: () => now, main: async () => main, ledger: () => {},
        build: async (_, cars) => ({ commit: car.head, merged: [...cars], conflicts: [] }),
        check: (commit, baseMain, cars, opts) => check(commit, baseMain, cars, opts.isolation),
        land: async () => { landed = true; return { landed: true, detail: 'fake merge' }; }, predictor: () => ({ cars: {}, paths: {} }),
      }, policy, { root: join(root, name) });
      const first = observeStall ? await Promise.race([started.then(() => 'started'), run.then(() => 'finished')]) : undefined;
      const landedBeforeRelease = landed;
      release();
      const result = await run;
      return { result, used, first, landedBeforeRelease };
    }
    const old = await replay(baseline, 'old', true);
    expect(old.first).toBe('started');
    expect(old.landedBeforeRelease).toBe(false);
    expect(old.used).toEqual(['aws11']);
    expect(old.result.landed.map(c => c.pr)).toEqual([49476]);
    const repaired = await replay(ratchetPool, 'new', false);
    expect(repaired.result.landed.map(c => c.pr)).toEqual([49476]);
    expect(repaired.used).toEqual(['aws3']);
  } finally { Date.now = oldNow; rmSync(root, { recursive: true, force: true }); }
}, 30000);
