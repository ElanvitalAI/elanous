import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fleetFacts, collectFleetFacts, snapshotSources, publishFleetFacts, factsToken } from '../../../kit/pr-facts/fleet.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { fileDeskStore, parseJobKinds, dispatchOnce, finish } from '../../../kit/gate-desk/index.js';
import { runPrFactsJob } from '../../../kit/gate-desk/live.js';
import { makeInputFp, prFactsJobInput } from '../../../kit/pr-facts/envelope.js';
import { PR_FACTS_BEGIN, PR_FACTS_END } from '../../../kit/pr-facts/worker.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';

// Synthetic events enter the same cache-only reader used by liveContext and the real desk/worker/publication path.
// Process lifecycle edges are n/a: this changes an existing job's payload, not its process supervision.
test('GOAL-JUDGE-FACTS-AS-FLEET-JOB-V2-PROOF: 100 cached PRs, 10 changes, 3 bodies, zero judge collects', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-fleet-scene-'));
  try {
    const prs = Array.from({ length: 100 }, (_, i) => i + 1);
    const heads = new Map(prs.map(pr => [pr, pr.toString(16).padStart(40, 'a')]));
    const generations = new Map(prs.map(pr => [pr, 0]));
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = parseJobKinds(readFileSync(new URL('../../../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8'));
    const cache = () => signingCache(root, pr => generations.get(pr), () => {}, {
      file: join(root, 'sign-cache.json'), epoch: () => 'semantic-rules', inactiveRefreshTicks: 6,
    });
    let collects = 0;
    const sources: CollectorDeps = { cacheDir: root, merged: heads, landedHead: pr => heads.get(pr) ?? null,
      prMeta: () => { throw new Error('Judge must not fetch metadata'); },
      receipt: (_pr, head) => { collects++; return { head, dir: 'receipt', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 }; },
      security: () => [], contractReview: () => ({ reviewCoreClear: true, securityClear: true }),
    };
    const seed = cache();
    for (const pr of prs) seed.begin(pr)({ pr, merged: true, ledgerHead: heads.get(pr), landedHead: heads.get(pr)!,
      receipt: { head: heads.get(pr)!, dir: 'receipt', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 },
      files: ['src/example.ts'], securityFindings: [], binding: null }, true);
    seed.flush(true);
    // Five moved heads plus five ledger-only events. No main/build churn enters this generation.
    for (const pr of prs.slice(0, 10)) generations.set(pr, 1);
    for (const pr of prs.slice(0, 5)) heads.set(pr, 'b'.repeat(39) + pr.toString(16));
    const metrics = cache(); metrics.cached(11, sources); metrics.cached(1, sources);
    expect(metrics.hitRatio()).toBe(0.5);
    const read = () => fleetFacts({ cache: cache(), sources, store, kinds, version: 'scene', build: 'b'.repeat(40),
      policyHash: 'c'.repeat(64), main: 'd'.repeat(40), pending: () => {} });
    expect(read()(prs, true).size).toBe(90);
    expect(collects).toBe(0);
    expect(store.list().filter(j => j.status === 'queued')).toHaveLength(10);
    read()(prs); // repeated wake while jobs are pending must not multiply them
    expect(store.list()).toHaveLength(10);
    const pool = ['local', 'spot', 'fixed'].map((role, i) => ({ host: `scene-body-${i}`, free: 1, role }));
    const hosts = new Set<string>();
    let peak = 0, active = 0, completed = 0;
    while (completed < 10) {
      const dispatch = dispatchOnce(store, kinds, { nowMs: Date.now(), runnerHost: 'scene-desk',
        alive: () => true, kill: () => {}, launch: () => 7, room: () => pool,
        registryHosts: () => new Set(pool.map(p => p.host)) });
      expect(dispatch.launched.length).toBeGreaterThan(0);
      let arrived = 0, release!: () => void;
      const barrier = new Promise<void>(resolve => { release = resolve; });
      await Promise.all(dispatch.launched.map(async launched => {
        const job = store.read(launched.key)!;
        hosts.add(job.host!);
        const input = prFactsJobInput(job.params)!;
        const source = snapshotSources(sources, input.pr, input.head);
        const signing = await collectFleetFacts(input.pr, input.head, source, root, async () => {
          active++; peak = Math.max(peak, active);
          if (++arrived === dispatch.launched.length) release();
          await barrier; active--;
          return new Map([[input.pr, { head: input.head, files: ['src/example.ts'], body: '', title: 'Measured on body' }]]);
        }, { head: () => null, paths: () => [], ownChange: () => '', delta: () => null });
        const outcome = runPrFactsJob(job, () => ({ kind: 'ran', commit: input.build, host: job.host!, ms: 0, rc: 0, stderr: Buffer.from(''),
          stdout: Buffer.from([PR_FACTS_BEGIN, JSON.stringify({ inputFp: makeInputFp(input), reasons: ['Body measured facts'],
            result: { ownChangeOk: true, ownScenes: [], diffScenes: [], signing } }), PR_FACTS_END, ''].join('\n')) }));
        if (!('envelope' in outcome)) throw new Error(JSON.stringify(outcome));
        finish(store, job.key, job.attempt, { rc: 0 }, Date.now(), () => store.withLock('sign-cache', () => {
          expect(publishFleetFacts(cache(), sources, outcome.envelope)).toBe(true);
          return join(root, 'sign-cache.json');
        }));
        // Replay after publication or a later ledger generation cannot publish over a newer row.
        expect(publishFleetFacts(cache(), sources, outcome.envelope)).toBe(false);
        completed++;
      }));
    }
    expect(peak).toBe(3);
    expect(hosts.size).toBe(3);
    expect(collects).toBe(10);
    const before = collects;
    expect(read()(prs, true).size).toBe(100);
    expect(collects - before).toBe(0);
    expect(store.list()).toHaveLength(10);
    const c = cache(), token = factsToken(c, 1);
    generations.set(1, 2);
    expect(factsToken(cache(), 1)).not.toBe(token);
    expect(read()([1]).size).toBe(0);
    expect(store.list()).toHaveLength(11);
    for (let i = 0; i < 4; i++) read()(prs, true); // inactive refresh is due at pass six
    expect(store.list().filter(j => j.status === 'queued')).toHaveLength(91);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
