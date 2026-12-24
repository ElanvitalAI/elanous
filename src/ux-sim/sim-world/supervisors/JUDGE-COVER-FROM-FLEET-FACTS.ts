import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import { collectFleetFacts, fleetFacts, snapshotSources, factsToken, publishFleetFacts } from '../../../kit/pr-facts/fleet.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { coverEvidence, generalReviewCoreClear, savedReviewAt } from '../../../kit/requirement-judge/contract-review.js';
import { loadSimEvidencePolicy, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import type { SimWorldScenario } from '../types.js';

const scene = 'CHILD-HARNESS-BG-SUBAGENT-WAIT';
const old = 101, repair = 102, a = 'a'.repeat(40), b = 'b'.repeat(40);
const diff = `diff --git a/src/ux-sim/worlds/packs/supervisors/child-harness-bg-subagent-wait.yaml b/src/ux-sim/worlds/packs/supervisors/child-harness-bg-subagent-wait.yaml\n+  - id: ${scene}\n+    module: src/ux-sim/sim-world/supervisors/child-harness-bg-subagent-wait.ts\n`;

type Case = 'covered' | 'unbound' | 'red' | 'unlanded' | 'unreadable';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-COVER-FROM-FLEET-FACTS', title: 'Fleet and headquarters join the same landed repair',
  async run(ctx) {
    const policy = loadSimEvidencePolicy();
    {
      const root = join(ctx.universeRoot, 'quota'); mkdirSync(root, { recursive: true });
      const filler = 100; const heads = new Map([[filler, 'c'.repeat(40)], [old, a], [repair, b]]);
      mkdirSync(join(root, 'review-results'), { recursive: true });
      writeFileSync(join(root, 'review-results', `pr-${old}-${a.slice(0, 12)}.json`), JSON.stringify({ pr: old,
        model: resourceFacts().review.primary, headCommit: a, reviewed: true, verdict: 'pass', mustFix: [],
        findings: [{ class: 'core', fixed: true, text: 'r1 core ①: reject stale head', scene }] }));
      const runId = `${repair}-${b.slice(0, 12)}-quota`;
      const runs: SimSummaryIn[] = [{ runId, summary: { schema: 'sim-world.summary/1', runId, sourceHead: b,
        scenarios: Array.from({ length: policy.minSeeds }, (_, seed) => policy.engines.map(engine => ({ scenario: scene,
          world: 'supervisors' as const, seed, engine: engine as 'graph' | 'legacy', expected: 'green' as const,
          actual: 'pass' as const, verdict: 'pass' as const, diffFirstLine: null, observedReason: null, dir: root, wallMs: 0 }))).flat() } }];
      const reads: number[] = []; const publications = new Map<number, boolean>();
      const signingPort = { beginPass: () => 1, tier: () => 'active', flush: () => {},
        begin: (pr: number) => (_facts: unknown, complete: boolean) => { publications.set(pr, complete); } } as unknown as CollectorDeps['signingCache'];
      const sources: CollectorDeps = { merged: heads, landedHead: pr => heads.get(pr) ?? null, cacheDir: root, signingCache: signingPort,
        metaFetchPerTick: 1, budget: { budgetMs: 10000, hardBudgetMs: 20000, carryMaxMs: 100000, clock: () => 1000 },
        prMeta: pr => ({ head: heads.get(pr)!, files: ['src/x.ts'], body: pr === repair ? `covers #${old} r1 core ① scene=${scene}` : '' }),
        receipt: () => null, security: () => [], ownChange: pr => { reads.push(pr); return pr === repair ? diff : ''; },
        contractReview: (pr, _head, supplies = []) => {
          const entry = pr === old ? savedReviewAt(root, old, a) : null;
          return { reviewCoreClear: !!entry && generalReviewCoreClear(entry, undefined, undefined,
            coverEvidence(root, supplies, runs, h => h === b ? readFileSync(new URL('./GOAL-JUDGE-CORE-SCENE-COVERS-PROOF.ts', import.meta.url), 'utf8') : null)), securityClear: false };
        } };
      const first = collectPrFacts([filler, repair, old], sources);
      const stored = JSON.parse(readFileSync(join(root, 'pr-facts.json'), 'utf8'));
      if (stored[String(repair)]) return { ok: false, diff: `Quota-deferred repair storage expected absent but observed present.` };
      if (publications.get(repair) !== false) return { ok: false, diff: `Quota-deferred repair publication complete expected false but observed ${publications.get(repair)}.` };
      if (!stored[String(filler)]) return { ok: false, diff: `Non-covering PR storage expected present but observed absent.` };
      if (first.get(old)?.reviewCoreClear !== false) return { ok: false, diff: `First-pass finding expected open but observed ${first.get(old)?.reviewCoreClear}.` };
      const beforeSecond = reads.filter(pr => pr === repair).length;
      const second = collectPrFacts([repair, old], sources);
      const secondReads = reads.filter(pr => pr === repair).length - beforeSecond;
      if (secondReads !== 1) return { ok: false, diff: `Second-pass repair diff reads expected 1 but observed ${secondReads}.` };
      if (second.get(old)?.reviewCoreClear !== true) return { ok: false, diff: `Second-pass finding expected covered but observed ${second.get(old)?.reviewCoreClear}.` };
      const legacy = join(ctx.universeRoot, 'legacy-quota'); mkdirSync(legacy, { recursive: true });
      // The first pass's metadata has no diff; synthesize the facts row old versions stored.
      const metadata = JSON.parse(readFileSync(join(root, 'pr-meta.json'), 'utf8'));
      delete metadata[String(repair)].diffScenes; delete metadata[String(repair)].diffScenesHead;
      delete metadata[String(repair)].diffScenesScoped; delete metadata[String(repair)].diffScenesIndex;
      writeFileSync(join(legacy, 'pr-meta.json'), JSON.stringify(metadata));
      writeFileSync(join(legacy, 'pr-facts.json'), JSON.stringify({ [repair]: { at: 1000, facts: first.get(repair) } }));
      const legacyReads: number[] = [];
      const oldSources: CollectorDeps = { ...sources, cacheDir: legacy, budget: { ...sources.budget!, budgetMs: 0 },
        ownChange: pr => { legacyReads.push(pr); return pr === repair ? diff : ''; } };
      const revived = collectPrFacts([repair], oldSources);
      if (legacyReads.filter(pr => pr === repair).length !== 1) return { ok: false, diff: `Legacy repair diff reads expected 1 but observed ${legacyReads.filter(pr => pr === repair).length}.` };
      if (revived.get(repair)?.diffScenes?.includes(scene) !== true) return { ok: false, diff: `Legacy repair scene expected present but observed ${JSON.stringify(revived.get(repair)?.diffScenes)}.` };
      collectPrFacts([repair], oldSources);
      if (legacyReads.filter(pr => pr === repair).length !== 1) return { ok: false, diff: `Legacy repair total diff reads expected 1 but observed ${legacyReads.filter(pr => pr === repair).length}.` };
      const empty = join(ctx.universeRoot, 'empty-diff'); mkdirSync(empty, { recursive: true });
      let emptyReads = 0;
      const emptySources: CollectorDeps = { ...sources, cacheDir: empty, ownChange: () => { emptyReads++; return ''; } };
      collectPrFacts([repair], emptySources);
      const emptyPath = join(empty, 'pr-facts.json');
      const emptyStored = existsSync(emptyPath) ? JSON.parse(readFileSync(emptyPath, 'utf8')) : {};
      if (!emptyStored[String(repair)]) return { ok: false, diff: `Read empty diff storage expected present but observed absent.` };
      const emptyMeta = JSON.parse(readFileSync(join(empty, 'pr-meta.json'), 'utf8'))[String(repair)].diffScenes;
      if (!Array.isArray(emptyMeta) || emptyMeta.length !== 0) return { ok: false, diff: `Read empty diff scenes expected [] but observed ${JSON.stringify(emptyMeta)}.` };
      collectPrFacts([repair], emptySources);
      if (emptyReads !== 1) return { ok: false, diff: `Empty diff total reads expected 1 but observed ${emptyReads}.` };
      ctx.recorder.event('quota.cover', { reads, legacyReads, emptyReads });
    }
    for (const kind of ['covered', 'unbound', 'red', 'unlanded', 'unreadable'] as const) {
      const root = join(ctx.universeRoot, kind); mkdirSync(join(root, 'review-results'), { recursive: true });
      writeFileSync(join(root, 'review-results', `pr-${old}-${a.slice(0, 12)}.json`), JSON.stringify({ pr: old,
        model: resourceFacts().review.primary, headCommit: a, reviewed: true, verdict: 'pass', mustFix: [],
        findings: [{ class: 'core', fixed: true, text: 'r1 core ①: reject stale head', scene }] }));
      const heads = new Map([[old, a], ...(kind === 'unlanded' ? [] : [[repair, b] as [number, string]])]);
      const body = kind === 'unbound' ? `covers #${old} r1 core ② scene=${scene}` : `covers #${old} r1 core ① scene=${scene}`;
      const meta = (pr: number) => ({ head: pr === old ? a : b, files: ['src/x.ts'], title: 'test', body: pr === old ? '' : body });
      const runId = `${repair}-${b.slice(0, 12)}-fixture`;
      const runs: SimSummaryIn[] = [{ runId, summary: { schema: 'sim-world.summary/1', runId, sourceHead: b,
        scenarios: Array.from({ length: policy.minSeeds }, (_, seed) => policy.engines.map(engine => ({ scenario: scene,
          world: 'supervisors' as const, seed, engine: engine as 'graph' | 'legacy', expected: 'green' as const,
          actual: kind === 'red' ? 'fail' as const : 'pass' as const, verdict: kind === 'red' ? 'regression' as const : 'pass' as const,
          diffFirstLine: null, observedReason: null, dir: root, wallMs: 0 }))).flat() } }];
      const sources: CollectorDeps = { merged: heads, landedHead: pr => heads.get(pr) ?? null, prMeta: meta,
        receipt: () => null, security: () => [], ownChange: pr => pr === repair ? (kind === 'unreadable' ? null : diff) : '',
        contractReview: (pr, _head, supplies = []) => {
          const entry = pr === old ? savedReviewAt(root, old, a) : null;
          return { reviewCoreClear: !!entry && generalReviewCoreClear(entry, undefined, undefined,
            coverEvidence(root, supplies, runs, h => h === b ? readFileSync(new URL('./GOAL-JUDGE-CORE-SCENE-COVERS-PROOF.ts', import.meta.url), 'utf8') : null)), securityClear: false };
        } };
      const collected = collectPrFacts([old, repair], sources);
      const hq = collected.get(old)?.reviewCoreClear;
      const cachePath = join(root, 'cache.json');
      const makeCache = () => signingCache(root, () => 0, () => {}, { file: cachePath, epoch: () => 'test', inactiveRefreshTicks: 100 });
      const cache = makeCache();
      for (const pr of [old, repair]) {
        if (!heads.has(pr)) continue;
        try {
          const head = heads.get(pr)!;
          const job = await collectFleetFacts(pr, head, snapshotSources(sources, pr, head), root, async () => new Map([[pr, meta(pr)]]),
            { head: () => null, paths: () => [], ownChange: sources.ownChange!, delta: () => null });
          const published = publishFleetFacts(cache, { ...sources, cacheDir: root }, { schema: 1, kind: 'pr-facts', pr, head,
            old: null, policyHash: 'c'.repeat(64), build: a, main: b, factsToken: factsToken(cache, pr), inputFp: 'fixture',
            host: 'fleet-fixture', jobKey: `job-${pr}`, attempt: 1, result: { signing: job, ownChangeOk: true }, reasons: ['fixture'], at: '2026-12-23T00:00:00Z' });
          if (!published) return { ok: false, diff: `PR ${pr} publication expected true but observed false.` };
        } catch (e) { if (kind !== 'unreadable' || pr !== repair) throw e; }
      }
      cache.flush(true);
      const read = fleetFacts({ cache: makeCache(), sources, store: fileDeskStore(join(root, 'desk')), kinds: {} as never,
        build: null, policyHash: null, main: null, version: 'test', pending: () => {} });
      const observed = read([old, repair], true, 'cache-only').get(old)?.reviewCoreClear;
      const expected = kind === 'covered';
      if (hq !== expected) return { ok: false, diff: `${kind} headquarters expected ${expected} but observed ${hq}.\n${JSON.stringify([...collected])}` };
      if (observed !== expected) return { ok: false, diff: `${kind} fleet expected ${expected} but observed ${observed}.` };
      const stored = JSON.parse(readFileSync(cachePath, 'utf8')).rows[String(old)].facts.reviewCoreClear;
      if (stored !== false) return { ok: false, diff: `${kind} stored old finding expected false but observed ${stored}.` };
      ctx.recorder.event('fleet.cover', { kind, hq, observed, stored });
    }
    return { ok: true };
  },
}];
