// PROMISE-KEPT-JUDGE-COLLECT-CHANGED-ONLY — In one collection a large folder is listed once and an unchanged pull request is not checked again
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import { createFreshFacts } from '../../../kit/pr-facts/port.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { findSameHeadPregateReceipt, freshPregateReceiptIndex, indexPregateReceiptDirs, pregateLaneDir } from '../../../kit/receipt/index.js';
import { readFocused } from '../../../land-graph/receipt-evidence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-JUDGE-COLLECT-CHANGED-ONLY',
    title: 'In one collection a large folder is listed once and an unchanged pull request is not checked again',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'promise-kept-collect');
      const lane = pregateLaneDir('PREGATE-GREEN', root);
      mkdirSync(lane, { recursive: true });
      for (let i = 0; i < 20_000; i++) writeFileSync(join(lane, `noise-${i}`), 'x');

      const head = 'a'.repeat(40);
      let lists = 0;
      const index = () => freshPregateReceiptIndex(() => root, {
        list: (state, kind, dir) => { lists++; return indexPregateReceiptDirs(state, kind, dir); },
      });

      const runCollect = (count: number, cacheDir: string, sc?: ReturnType<typeof signingCache>, postLand = false) => {
        const prs = Array.from({ length: count }, (_, i) => i + 1);
        const idx = index();
        let reads = 0;
        let pass: { fresh: number; cached: number } | undefined;
        const cache = sc ?? signingCache(root, pr => ({ pr, landed: true }), () => {}, {
          file: join(cacheDir, 'sign.json'), epoch: () => 'scene', inactiveRefreshTicks: 10,
        });
        const deps: CollectorDeps = {
          merged: new Map(prs.map(pr => [pr, head])),
          landedHead: () => head,
          cacheDir,
          prMeta: () => ({ head, files: ['src/x.ts'], title: 'fixture', body: null, headRef: null }),
          receipt: (pr, h) => {
            reads++;
            const r = findSameHeadPregateReceipt(root, pr, h, { dirs: idx });
            if (!r) return null;
            const f = readFocused(r);
            const focused = f === 'unreadable' ? (typeof r.focusedExit === 'number' ? { exit: r.focusedExit } : null)
              : 'swept' in f ? { exit: f.exit } : { pass: f.pass, fail: f.fail };
            return {
              head: r.head, dir: r.dir, focusedFiles: r.focused.length, focusedList: r.focused, focused, focusedExit: r.focusedExit ?? null,
              ...(r.grade ? { grade: r.grade } : {}),
            };
          },
          security: () => [],
          securityPostLand: () => postLand,
          signingCache: cache,
          budget: { budgetMs: 1_000_000_000, hardBudgetMs: 1_000_000_000, carryMaxMs: 10_000_000, onPass: row => { pass = row; } },
        };
        const before = lists;
        const facts = collectPrFacts(prs, deps);
        return { lists: lists - before, reads, size: facts.size, pass, cache, facts };
      };

      // U1: 100 PRs vs 1,500 PRs over 20,000 files each list the folder exactly once.
      const small = runCollect(100, join(root, 'u1-small'));
      const large = runCollect(1500, join(root, 'u1-large'));

      // C1: Reuse in the same process avoids rechecking unchanged PRs (0 receipt reads for the 100 unchanged PRs).
      const c1Dirs: string[] = [];
      for (let pr = 1; pr <= 100; pr++) {
        const d = join(lane, `${pr}-${head.slice(0, 12)}-ok`);
        mkdirSync(d, { recursive: true });
        writeFileSync(join(d, 'receipt.json'), JSON.stringify({ pr, head, focused: [{ file: 'a.test.ts', pass: 1, fail: 0 }], steps: [{ name: 'focused', exit: 0 }] }));
        c1Dirs.push(d);
      }
      const c1Dir = join(root, 'c1');
      const c1Pass1 = runCollect(100, c1Dir);
      const added101 = join(lane, `101-${head.slice(0, 12)}-add`);
      mkdirSync(added101, { recursive: true });
      writeFileSync(join(added101, 'receipt.json'), JSON.stringify({ pr: 101, head, focused: [{ file: 'a.test.ts', pass: 1, fail: 0 }], steps: [{ name: 'focused', exit: 0 }] }));
      const c1Pass2 = runCollect(101, c1Dir, c1Pass1.cache);
      const c1Pass3 = runCollect(101, c1Dir, c1Pass1.cache);
      rmSync(added101, { recursive: true });
      for (const d of c1Dirs) rmSync(d, { recursive: true });

      // E1: Add, same-size replace, and remove between ticks are detected by the next tick.
      const edgeRoot = join(root, 'edge');
      const edgeLane = pregateLaneDir('PREGATE-GREEN', edgeRoot);
      mkdirSync(edgeLane, { recursive: true });
      const persistent = freshPregateReceiptIndex(() => edgeRoot);
      const pathFor = (pr: number, tag: string) => join(edgeLane, `${pr}-${head.slice(0, 12)}-${tag}`);
      const put = (pr: number, tag: string) => {
        const dir = pathFor(pr, tag);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr, head, focused: [], steps: [] }));
        return dir;
      };
      const beforeReplace = put(3001, 'old');
      const beforeRemove = put(3002, 'old');
      const edgePrs = [3001, 3002, 3003];
      const edgeTick = () => collectPrFacts(edgePrs, {
        merged: new Map(edgePrs.map(pr => [pr, head])),
        landedHead: () => head,
        prMeta: () => ({ head, files: ['src/x.ts'], body: null }),
        security: () => [],
        receipt: (pr, h) => {
          const r = findSameHeadPregateReceipt(edgeRoot, pr, h, { dirs: persistent });
          return r ? { head: r.head, dir: r.dir, focusedFiles: r.focused.length, focusedList: r.focused, focused: null, focusedExit: r.focusedExit ?? null } : null;
        },
      });
      const eInit = edgeTick();
      const addedDir = put(3003, 'add');
      const eAdded = edgeTick();
      const replacedDir = pathFor(3001, 'new');
      renameSync(beforeReplace, replacedDir);
      const eReplaced = edgeTick();
      rmSync(beforeRemove, { recursive: true });
      const eRemoved = edgeTick();

      // E2: Signing guards preserved — final lookup (previous !== undefined) still checks stillValid,
      // securityPostLand toggle in same process invalidates reuse, and new process checks once.
      const guardDir = join(root, 'guards');
      let guardSecurity: string[] = [];
      let guardReads = 0;
      let guardPostLand = false;
      const makeGuardCache = () => signingCache(root, pr => ({ pr, landed: true }), () => {}, {
        file: join(guardDir, 'sign.json'), epoch: () => 'scene', inactiveRefreshTicks: 10,
      });
      const guardDeps = (sc: ReturnType<typeof signingCache>): CollectorDeps => ({
        merged: new Map([[4001, head]]),
        landedHead: () => head,
        cacheDir: guardDir,
        prMeta: () => ({ head, files: ['src/x.ts'], title: 'guard', body: null, headRef: null }),
        receipt: () => { guardReads++; return { head, dir: join(lane, '4001'), focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 }; },
        security: () => guardSecurity,
        securityPostLand: () => guardPostLand,
        signingCache: sc,
        budget: { budgetMs: 1_000_000_000, hardBudgetMs: 1_000_000_000, carryMaxMs: 10_000_000 },
      });
      const gCache1 = makeGuardCache();
      collectPrFacts([4001], guardDeps(gCache1));
      const fresh = createFreshFacts(guardDeps(gCache1), () => [4001]);
      const cell = { id: '4001', status: 'yellow' } as Parameters<typeof fresh>[0];
      const readsBeforePrior = guardReads;
      const prior = fresh(cell);
      const readsOnPrior = guardReads - readsBeforePrior;
      guardSecurity = ['secret-leak'];
      const readsBeforeFinal = guardReads;
      const finalFacts = fresh(cell, prior);
      const readsOnFinal = guardReads - readsBeforeFinal;

      // securityPostLand flip in same process invalidates reuse
      guardSecurity = [];
      const gCache2 = makeGuardCache();
      const pl1 = collectPrFacts([4001], guardDeps(gCache2));
      guardPostLand = true;
      const pl2 = collectPrFacts([4001], guardDeps(gCache2));

      // New process (fresh cache from disk) checks once and catches security finding
      guardPostLand = false;
      const gCache3 = makeGuardCache();
      collectPrFacts([4001], guardDeps(gCache3));
      guardSecurity = ['disk-finding'];
      const gCache4 = makeGuardCache();
      const diskCheck = collectPrFacts([4001], guardDeps(gCache4));

      ctx.recorder.event('promise-kept:collect', {
        smallLists: small.lists, largeLists: large.lists,
        c1Pass1Reads: c1Pass1.reads, c1Pass2Reads: c1Pass2.reads, c1Pass3Reads: c1Pass3.reads,
        c1Pass2Cached: c1Pass2.pass?.cached ?? -1, c1Pass2Fresh: c1Pass2.pass?.fresh ?? -1,
        readsOnPrior, readsOnFinal,
      });

      const problems = [
        small.size !== 100 || large.size !== 1500 || small.lists !== 1 || large.lists !== small.lists
          ? `U1: expected 100 and 1500 PRs over 20000 files to list 1 time each; got ${small.lists} and ${large.lists}` : '',
        c1Pass1.lists !== 1 || c1Pass1.reads !== 100
          ? `C1.1: expected pass 1 to list 1 time and read 100 receipts; got lists=${c1Pass1.lists} reads=${c1Pass1.reads}` : '',
        c1Pass2.lists !== 1 || c1Pass2.pass?.fresh !== 1 || c1Pass2.pass?.cached !== 100 || c1Pass2.reads !== 1
          ? `C1.2: expected pass 2 (100 unchanged + 1 new) to list 1 time, 1 fresh, 100 cached, 1 receipt read; got lists=${c1Pass2.lists} fresh=${c1Pass2.pass?.fresh} cached=${c1Pass2.pass?.cached} reads=${c1Pass2.reads}` : '',
        c1Pass3.lists !== 0 || c1Pass3.pass?.fresh !== 0 || c1Pass3.pass?.cached !== 101 || c1Pass3.reads !== 0
          ? `C1.3: expected pass 3 (all unchanged) to list 0 times, 0 fresh, 101 cached, 0 receipt reads; got lists=${c1Pass3.lists} fresh=${c1Pass3.pass?.fresh} cached=${c1Pass3.pass?.cached} reads=${c1Pass3.reads}` : '',
        eInit.get(3001)?.receipt?.dir !== beforeReplace || eInit.get(3002)?.receipt?.dir !== beforeRemove
          ? `E1.0: initial real receipts missing` : '',
        eAdded.get(3003)?.receipt?.dir !== addedDir
          ? `E1.1: added receipt not detected (got ${eAdded.get(3003)?.receipt?.dir ?? 'none'})` : '',
        eReplaced.get(3001)?.receipt?.dir !== replacedDir
          ? `E1.2: same-size replacement not detected (got ${eReplaced.get(3001)?.receipt?.dir ?? 'none'})` : '',
        eRemoved.get(3002)?.receipt !== null
          ? `E1.3: removed receipt still present` : '',
        readsOnPrior !== 0 || readsOnFinal < 1 || !finalFacts.get(4001)?.securityFindings.includes('secret-leak')
          ? `E2.1: signing guard failed (readsOnPrior=${readsOnPrior}, readsOnFinal=${readsOnFinal}, findings=${JSON.stringify(finalFacts.get(4001)?.securityFindings)})` : '',
        pl1.get(4001)?.securityPostLand === true || pl2.get(4001)?.securityPostLand !== true
          ? `E2.2: securityPostLand toggle not observed on reuse (pl1=${pl1.get(4001)?.securityPostLand}, pl2=${pl2.get(4001)?.securityPostLand})` : '',
        !diskCheck.get(4001)?.securityFindings.includes('disk-finding')
          ? `E2.3: new process did not detect security finding on persisted row` : '',
      ].filter(Boolean);

      if (problems.length) {
        const msg = problems.join('\u2028');
        return simWorldFailure(msg, msg);
      }
      return { ok: true };
    },
  },
];
