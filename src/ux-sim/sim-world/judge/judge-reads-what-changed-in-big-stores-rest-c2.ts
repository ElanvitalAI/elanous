// JUDGE-READS-WHAT-CHANGED-IN-BIG-STORES-REST-C2 — A fresh process deciding one cell reads only that cell's PR rows from pr-meta and sign-cache
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeMetaPr } from '../../../kit/pr-facts/meta-batch.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { collectPrFacts, type CollectorDeps, type PrMeta } from '../../../judge-butler/collector.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JUDGE-READS-WHAT-CHANGED-IN-BIG-STORES-REST-C2',
    title: "A fresh process deciding one cell reads only that cell's PR rows from pr-meta and sign-cache",
    async run(ctx) {
      const root = join(ctx.universeRoot, `big-stores-c2-${ctx.seed}`);
      const home = join(root, 'loop-agents', 'judge-butler');
      mkdirSync(home, { recursive: true });
      const metaFile = join(home, 'pr-meta.json');
      const signFile = join(home, 'sign-cache.json');
      mkdirSync(join(root, 'stage-ledger'), { recursive: true });

      const targetPr = 50101;
      const otherPrs = [50102, 50103, 50104, 50105];
      const allPrs = [targetPr, ...otherPrs];
      const headOf = (pr: number) => `${pr}`.padStart(40, 'a');
      const cellOf = (pr: number) => (pr === targetPr ? 'CELL-A' : `CELL-OTHER-${pr}`);

      const metaOf = (pr: number): PrMeta => ({
        head: headOf(pr),
        base: '0'.repeat(40),
        baseRef: 'main',
        state: 'MERGED',
        reviewDecision: 'APPROVED',
        labels: ['ready'],
        changedFiles: 1,
        additions: 5,
        deletions: 1,
        files: [`docs/cell-${pr}.md`],
        title: `feat: ${cellOf(pr)}`,
        body: `칸: ${cellOf(pr)}`,
        headRef: `feat-${pr}`,
      });

      const merged = new Map<number, string>(allPrs.map(pr => [pr, headOf(pr)]));
      const cells = allPrs.map(pr => ({ id: cellOf(pr), status: 'yellow' as const, evidence: `#${pr} merged` }));

      for (const pr of allPrs) {
        writeMetaPr(metaFile, pr, metaOf(pr));
      }

      // Seed sign-cache via the real collector + signingCache path and flush to disk.
      const seedCache = signingCache(root, pr => ({ pr, head: headOf(pr) }), () => {}, {
        file: signFile,
        rulesRoot: REPO,
        scenes: () => new Map(),
        inactiveRefreshTicks: 100,
      });
      const seedDeps: CollectorDeps = {
        signingCache: seedCache,
        cacheDir: home,
        merged,
        landedHead: pr => headOf(pr),
        mergedHead: pr => headOf(pr),
        cells,
        prMeta: pr => metaOf(pr),
        receipt: (pr, head) => ({ head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 3, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: [`docs/cell-${pr}.md`] }),
        security: () => [],
        contractReview: () => ({ reviewCoreClear: true, securityClear: true }),
      };
      seedCache.beginPass();
      const seeded = collectPrFacts(allPrs, seedDeps);
      for (const pr of allPrs) {
        const f = seeded.get(pr);
        if (!f) return simWorldFailure(`seed failed for PR ${pr}`, 'seed missing');
        const publish = seedCache.begin(pr, 'collect');
        seedCache.track(() => publish(f, true));
      }
      seedCache.flush(true);

      // Verify per-PR store files exist on disk for every PR before spawning fresh process.
      for (const pr of allPrs) {
        if (!existsSync(join(home, 'pr-meta', `${pr}.json`))) {
          return simWorldFailure(`missing per-PR pr-meta file for ${pr}`, 'missing per-pr pr-meta');
        }
        if (!existsSync(join(home, 'sign-cache.json.v3.d', `${pr}.json`))) {
          return simWorldFailure(`missing per-PR sign-cache file for ${pr}`, 'missing per-pr sign-cache');
        }
      }

      // Run a fresh process that decides ONE cell (CELL-A) and records every read under home.
      const scriptPath = join(root, 'decide-one-cell.ts');
      writeFileSync(scriptPath, `
import { spyOn } from 'bun:test';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { signingCache } from ${JSON.stringify(join(REPO, 'src/kit/pr-facts/sign-cache.ts'))};
import { readMetaPr } from ${JSON.stringify(join(REPO, 'src/kit/pr-facts/meta-batch.ts'))};
import { fileMemory } from ${JSON.stringify(join(REPO, 'src/judge-butler/memory.ts'))};
import { decideReady } from ${JSON.stringify(join(REPO, 'src/kit/judge-queue/flow.ts'))};

const home = ${JSON.stringify(home)};
const root = ${JSON.stringify(root)};
const repo = ${JSON.stringify(REPO)};
const cellId = process.argv[2];
const cellPr = Number(process.argv[3]);
const allPrs = ${JSON.stringify(allPrs)};
const headOf = (pr: number) => String(pr).padStart(40, 'a');

const reads: string[] = [];
const origReadFileSync = fs.readFileSync;
spyOn(fs, 'readFileSync').mockImplementation(((path: Parameters<typeof fs.readFileSync>[0], ...rest: unknown[]) => {
  if (typeof path === 'string' && path.startsWith(home)) reads.push(path.slice(home.length + 1));
  return (origReadFileSync as (...args: unknown[]) => unknown)(path, ...rest);
}) as typeof fs.readFileSync);

const cache = signingCache(root, pr => ({ pr, head: headOf(pr) }), () => {}, {
  file: join(home, 'sign-cache.json'),
  rulesRoot: repo,
  scenes: () => new Map(),
  inactiveRefreshTicks: 100,
});
const merged = new Map(allPrs.map((pr: number) => [pr, headOf(pr)]));
const cells = allPrs.map((pr: number) => ({ id: pr === ${targetPr} ? 'CELL-A' : 'CELL-OTHER-' + pr, status: 'yellow' as const, evidence: '#' + pr + ' merged' }));
const deps = {
  signingCache: cache,
  cacheDir: home,
  merged,
  landedHead: (pr: number) => headOf(pr),
  mergedHead: (pr: number) => readMetaPr(join(home, 'pr-meta.json'), pr)?.head ?? null,
  cells,
  prMeta: () => null,
  receipt: (pr: number, head: string) => ({ head, dir: 'PREGATE-GREEN/' + pr + '-' + head.slice(0, 12) + '-sim', focusedFiles: 1, focused: { pass: 3, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['docs/cell-' + pr + '.md'] }),
  security: () => [],
  contractReview: () => ({ reviewCoreClear: true, securityClear: true }),
};

const tier = cache.tier(cellPr, deps);
const facts = cache.cached(cellPr, deps, tier === 'reuse');
const prFacts = new Map();
if (facts) prFacts.set(cellPr, facts);

const signed: string[] = [];
const view = {
  now: new Date('2026-12-25T01:00:00.000Z'),
  version: '0.4.28',
  actable: true,
  targetWhy: 'ok',
  build: 'sim-build',
  main: '0'.repeat(40),
  cells,
  prFacts,
  restrictionSnapshot: { restrictions: [] },
  holds: [],
  blocks: [],
  hands: [],
  factsWaiting: [],
  landingPrs: new Set<number>(),
  receiptAskJobs: [],
  mainAskJobs: [],
};
const ports = {
  merged: new Set(allPrs),
  freshFacts: () => prFacts,
  readCell: (id: string) => cells.find(c => c.id === id) ?? null,
  recoverCell: (id: string) => cells.find(c => c.id === id) ?? null,
  sign: (id: string, _signed: unknown, _expected: unknown, _meta: unknown, commit: (write: () => void) => void) => {
    commit(() => {
      const row = cells.find(c => c.id === id) as { status: string; updatedBy?: string } | undefined;
      if (row) { row.status = 'green'; row.updatedBy = 'JUDGE-BUTLER'; }
      signed.push(id);
    });
  },
  setBack: () => {},
  statusOn: () => {},
  memory: fileMemory(root),
};

const res = await decideReady({ cell: cellId, demand: 1, event: { kind: 'facts', pr: cellPr, cell: cellId } }, view as never, ports as never);
console.log(JSON.stringify({ signed, resultSigned: res?.signed ?? [], notSigned: res?.notSigned ?? [], signRefused: res?.signRefused ?? [], reads }));
`);

      const runFresh = (cellId: string, pr: number) => {
        const out = execFileSync('bun', [scriptPath, cellId, String(pr)], { cwd: REPO, encoding: 'utf8' });
        return JSON.parse(out.trim().split('\n').pop()!) as { signed: string[]; resultSigned: string[]; reads: string[] };
      };

      const a = runFresh('CELL-A', targetPr);
      const prMetaReadsA = [...new Set(a.reads.filter(p => p.startsWith('pr-meta')))];
      const signCacheRowReadsA = [...new Set(a.reads.filter(p => p.startsWith('sign-cache.json.v3.d/')))];

      const failures: string[] = [];
      if (JSON.stringify(prMetaReadsA) !== JSON.stringify([`pr-meta/${targetPr}.json`])) {
        failures.push(`C1: pr-meta reads for CELL-A expected ["pr-meta/${targetPr}.json"] observed ${JSON.stringify(prMetaReadsA)}`);
      }
      if (JSON.stringify(signCacheRowReadsA) !== JSON.stringify([`sign-cache.json.v3.d/${targetPr}.json`])) {
        failures.push(`C1: sign-cache row reads for CELL-A expected ["sign-cache.json.v3.d/${targetPr}.json"] observed ${JSON.stringify(signCacheRowReadsA)}`);
      }
      if (!a.signed.includes('CELL-A')) {
        failures.push(`U1: CELL-A expected signed in fresh process observed ${JSON.stringify(a.signed)}`);
      }

      // E1: other PR rows stay intact and a second fresh process deciding CELL-OTHER-50102 reads only 50102.
      const b = runFresh('CELL-OTHER-50102', 50102);
      const prMetaReadsB = [...new Set(b.reads.filter(p => p.startsWith('pr-meta')))];
      const signCacheRowReadsB = [...new Set(b.reads.filter(p => p.startsWith('sign-cache.json.v3.d/')))];
      if (JSON.stringify(prMetaReadsB) !== JSON.stringify(['pr-meta/50102.json'])) {
        failures.push(`E1: pr-meta reads for CELL-OTHER-50102 expected ["pr-meta/50102.json"] observed ${JSON.stringify(prMetaReadsB)}`);
      }
      if (JSON.stringify(signCacheRowReadsB) !== JSON.stringify(['sign-cache.json.v3.d/50102.json'])) {
        failures.push(`E1: sign-cache row reads for CELL-OTHER-50102 expected ["sign-cache.json.v3.d/50102.json"] observed ${JSON.stringify(signCacheRowReadsB)}`);
      }
      if (!b.signed.includes('CELL-OTHER-50102')) {
        failures.push(`E1: CELL-OTHER-50102 expected signed observed ${JSON.stringify(b.signed)}`);
      }

      ctx.recorder.event('judge.big-stores.c2', { a, b, failures });
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: failures.length ? 0 : 2, calls: prMetaReadsA.length + signCacheRowReadsA.length });
      if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]!);
      return { ok: true };
    },
  },
];
