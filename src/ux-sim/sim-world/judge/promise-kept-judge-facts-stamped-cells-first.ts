// PROMISE-KEPT-JUDGE-FACTS-STAMPED-CELLS-FIRST — Stamped cells PR facts are read before all other cells including refreshes
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { factsReadOrder, orderedFactsRead } from '../../../kit/pr-facts/read-order.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import { sealRecord } from '../../../kit/undo-records/seal.js';
import { writeUndoStore } from '../../../kit/undo-records/store.js';
import { simWorldScenarios as stampedBaselineScenarios } from './JUDGE-FACTS-STAMPED-CELLS-FIRST.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-JUDGE-FACTS-STAMPED-CELLS-FIRST',
    title: 'Stamped cells PR facts are read before all other cells including refreshes',
    async run(ctx) {
      // E1: Everything that judge/JUDGE-FACTS-STAMPED-CELLS-FIRST checks today still holds
      const baselineResult = await stampedBaselineScenarios[0]!.run({
        ...ctx,
        universeRoot: join(ctx.universeRoot, 'baseline-e1'),
      });
      if (!baselineResult.ok) return baselineResult;

      // C1 + U1: With cleared saved facts, 3,000 waiting landed PRs, 3 fully stamped cells far back,
      // and an ordinary cell with an eligible landed-text refresh, BOTH orderedFactsRead (live) and
      // collectLocalFacts (local-batch.ts GitHub reads) read the 3 stamped cells' PRs first.
      const root = join(ctx.universeRoot, 'promise-kept-stamped');
      const origin = join(root, 'origin'), home = join(root, 'home');
      for (const dir of [origin, home, join(root, 'memory')]) mkdirSync(dir, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', ['-C', origin, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'base'); git('remote', 'add', 'origin', origin);
      const base = git('rev-parse', 'HEAD');
      mkdirSync(join(origin, 'src'), { recursive: true });
      writeFileSync(join(origin, 'src', 'change.ts'), 'change\n');
      git('add', 'src/change.ts'); git('commit', '-qm', 'change');
      const head = git('rev-parse', 'HEAD');

      const proof = { kind: 'sim', ref: 'judge/PROMISE-KEPT-JUDGE-FACTS-STAMPED-CELLS-FIRST', status: 'exists' } as const;
      const contract: GoalContract = {
        contract: 'goal-contract@1',
        core: [{ id: 'C1', claim: 'core', security4: 'none', proof }],
        edges: [{ id: 'E1', case: 'edge', expect: 'fixed', proof }],
        universe: [{ id: 'U1', universe: 'test', event: 'universe', proof }],
      };
      const cell = (id: string, pr: number, stamped = false): CellIn => ({
        id, status: 'yellow', evidence: `#${pr}`, updatedAt: stamped ? '2026-12-20' : '2026-12-01', contract,
      });
      const other = Array.from({ length: 3000 }, (_, i) => cell(`other-${i}`, i + 10001));
      const priority = [cell('first', 14001, true), cell('second', 14002, true), cell('third', 14003, true)];
      const cells = [...other, ...priority];
      const priorityPrs = [14001, 14002, 14003];
      const allPrs = [...other.map((_, i) => i + 10001), ...priorityPrs];
      execFileSync('git', ['-C', origin, 'update-ref', '--stdin'], { input: allPrs.map(pr => `update refs/pull/${pr}/head ${head}\n`).join('') });

      const records: Measurement[] = priority.flatMap(c => ['C1', 'E1', 'U1'].map(row => ({
        cell: c.id, row, part: 'part', rowHash: '', scene: '', sceneFiles: {}, productFiles: {}, commit: '', patch: '', firstRedLine: '', greenSeeds: [], without: 'red' as const, server: '', time: '',
      })));
      writeUndoStore(root, [], records);
      writeFileSync(join(root, 'undo-records', 'records.jsonl'), records.map(r => JSON.stringify(sealRecord(root, r))).join('\n') + '\n');

      // Seed saved facts for priority PRs, then empty sign-cache.json to prove cleared saved facts.
      const metaFile = join(home, 'pr-meta.json'), cacheFile = join(home, 'sign-cache.json');
      const seededMeta = Object.fromEntries(other.map((_, i) => [
        i + 10001,
        { head, base, state: 'MERGED', files: ['src/change.ts'], title: `PR ${i + 10001}`, body: '', headRef: `branch-${i + 10001}`, textReadAt: i === 0 ? 0 : 1_000_000_000 },
      ]));
      writeFileSync(metaFile, JSON.stringify(seededMeta));

      const open = () => {
        const cache = signingCache(home, () => undefined, () => {}, { file: cacheFile, epoch: () => 'rules', inactiveRefreshTicks: 100 });
        const sources: CollectorDeps = {
          cells,
          signingCache: cache,
          cacheDir: home,
          merged: new Map(allPrs.map(pr => [pr, base])),
          landedHead: () => null,
          mergedHead: () => head,
          prMeta: pr => ({ head, files: ['src/change.ts'], title: `PR ${pr}`, body: '', headRef: `branch-${pr}` }),
          receipt: () => null,
          security: () => [],
          contractReview: () => ({ reviewCoreClear: true, securityClear: true }),
        };
        return { cache, sources };
      };
      const seed = open();
      collectPrFacts(priorityPrs, seed.sources);
      seed.cache.flush(true);
      const saved = JSON.parse(readFileSync(cacheFile, 'utf8')) as { rows: Record<string, unknown> };
      if (Object.keys(saved.rows).length !== 3) {
        return { ok: false, diff: `U1 saved facts before clearing expected 3, observed ${Object.keys(saved.rows).length}` };
      }
      saved.rows = {};
      writeFileSync(cacheFile, JSON.stringify(saved));
      const fresh = open();

      // Verify baseline without stamped priority puts 14001..14003 at >= 3000.
      const baselineOrder = factsReadOrder(cells, new Set(allPrs), () => 0);
      for (const pr of priorityPrs) {
        if (baselineOrder.indexOf(pr) < 3000) {
          return { ok: false, diff: `U1 far behind line expected PR ${pr} >= 3000, observed ${baselineOrder.indexOf(pr)}` };
        }
      }

      // C1/U1 live path: orderedFactsRead handOff must place 14001, 14002, 14003 before ordinary refresh 10001.
      let liveJobs: readonly number[] = [];
      orderedFactsRead({
        cells, pending: new Set(), due: new Set(), stateRoot: root, sources: fresh.sources,
        batch: () => ({ metaFile, now: () => 1_000_000_000, open } as never),
        handOff: result => { liveJobs = result; },
      })(new Set(allPrs));
      for (const pr of priorityPrs) {
        if (!liveJobs.slice(0, 3).includes(pr)) {
          return { ok: false, diff: `C1 live order expected stamped PR ${pr} in first 3 before refresh 10001, observed first 4 = [${liveJobs.slice(0, 4).join(', ')}]` };
        }
      }
      if (liveJobs[3] !== 10001) {
        return { ok: false, diff: `U1 ordinary refresh expected PR 10001 at index 3 after stamped PRs, observed ${liveJobs.indexOf(10001)}` };
      }

      // C1/U1 local-batch path via shipped entry (runTick -> orderedFactsRead -> collectLocalFacts):
      // 14001..14003 have no meta yet (cold) while 10001 has an eligible landed-text refresh (textReadAt: 0).
      // With restMax=3, only the first 3 GitHub reads run; they MUST be 14001, 14002, 14003 (not 10001).
      const store = fileDeskStore(join(root, 'desk')), pending = new Set<number>();
      const ghCalls: number[][] = [];
      let clock = 1_000_000_000;
      const batch = () => ({
        store,
        open,
        metaFile,
        repo: origin,
        budgetMs: 60_000,
        restMax: 3,
        perCall: 3,
        chunk: 3,
        now: () => clock,
        mirror: (prs: number[]) => judgeMirror(origin, prs, origin),
        merged: (prs: readonly number[]) => {
          ghCalls.push([...prs]);
          clock += 60_000;
          return {
            refused: false,
            rows: new Map(prs.map(pr => [pr, {
              head, base, state: 'MERGED' as const, title: `PR ${pr}`, body: '', headRef: `branch-${pr}`, baseRef: 'main',
              labels: [], changedFiles: 1, additions: 1, deletions: 0,
            }])),
          };
        },
      });
      const ports: ButlerPorts = {
        memory: fileMemory(join(root, 'memory')),
        merged: new Set(allPrs),
        sign: () => { throw new Error('facts are not ready'); },
        readCell: id => cells.find(c => c.id === id) ?? null,
        freshFacts: () => new Map(),
        pendingFacts: pr => pending.has(pr),
        enqueueFacts: orderedFactsRead({ cells, pending, due: new Set(), stateRoot: root, sources: fresh.sources, batch }),
        expireHolds: () => [],
        post: () => null,
        answerHand: () => null,
        escalateHand: () => null,
      };
      const view: ButlerView = {
        now: new Date('2026-12-22T09:29:00Z'),
        version: '0.4.28',
        cells: [],
        factsWaiting: cells,
        prFacts: new Map(),
        holds: [],
        blocks: [],
        hands: [],
      };
      const tick = await runTick(view, ports);
      if (tick.factsMissDeferred !== cells.length) {
        return { ok: false, diff: `U1 expected ${cells.length} waiting cells, observed ${tick.factsMissDeferred}` };
      }
      if (!ghCalls.length || ghCalls[0]!.includes(10001) || !priorityPrs.every(pr => ghCalls[0]!.includes(pr))) {
        return { ok: false, diff: `C1 local-batch GitHub read expected first batch [14001, 14002, 14003] before refresh 10001, observed ${JSON.stringify(ghCalls[0] ?? [])}` };
      }
      const after = open();
      for (const pr of priorityPrs) {
        if (after.cache.tier(pr, after.sources) !== 'reuse') {
          return { ok: false, diff: `C1 expected stamped PR ${pr} published to reuse in first pass, observed ${after.cache.tier(pr, after.sources)}` };
        }
      }

      ctx.recorder.event('promise-kept-judge-facts-stamped-cells-first', {
        liveFirst4: liveJobs.slice(0, 4),
        ghFirstBatch: ghCalls[0],
      });
      return { ok: true };
    },
  },
];
