// SIM-WORLD supervisors/LAND-DECIDE-INCREMENTAL (0.4.3 P0):
// Verifies across seeds 1..5 on both engines (legacy + graph):
//   1. Cold tick evaluates all 250 open PRs and persists decide-cache.json.
//   2. Warm tick with 3 dirty PRs (head-changed, main-touched-files, receipt-changed) reuses 247 PRs
//      with 0 per-PR receipt reads for unchanged PRs and keeps `last-tick.json` decideMs <= 60000 ms.
//   3. Smart-merge push event triggers `redecideSinglePr` immediately, flipping `graph status` ledger
//      projection from stale `@oldHead refused merge-conflict` to `@newHead decision land` within <= 3 min.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  redecideSinglePr,
  type IncrementalDecideDeps,
} from '../../../land-graph/incremental-decide.js';
import {
  appendLedger,
  readLedger,
  tickLand,
  type LandDeps,
  type PrInfo,
  type Receipt,
} from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

const sha = (tag: string, n: number): string => `${tag}${String(n).padStart(40 - tag.length, '0')}`;

function makePr(n: number): PrInfo {
  return {
    number: n,
    head: sha('a', n),
    base: 'main',
    draft: false,
    state: 'OPEN',
    title: `feat: incremental decide sim #${n}`,
    author: 'HAND-AGY-3',
    files: [`src/sim-inc-${n}/mod.ts`],
    headRef: `hand-agy-3/sim-${n}`,
  };
}

function makeReceipt(pr: number, head: string): Receipt {
  return {
    dir: `/sim/PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`,
    head,
    host: 'sim',
    focused: [`src/sim-inc-${pr}/mod.test.ts`],
    rawDir: '',
    focusedExit: 0,
    grade: 'L2',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-DECIDE-INCREMENTAL',
    title: '250-PR incremental decide reuses unchanged PRs (decideMs <= 60000) and smart-merge push re-decides immediately',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, `land-inc-s${ctx.seed}-${ctx.engine}`);
      mkdirSync(stateRoot, { recursive: true });
      const total = 250;
      const prs = Array.from({ length: total }, (_, idx) => makePr(50000 + ctx.seed * 1000 + idx));
      const headIdx = (ctx.seed * 7) % 100;
      const mainIdx = 100 + ((ctx.seed * 11) % 70);
      const rcptIdx = 170 + ((ctx.seed * 13) % 70);

      let curMain = sha('m', ctx.seed * 10 + 1);
      let mainDelta = new Set<string>();
      const receiptFps = new Map<number, string>(prs.map((p) => [p.number, `none:${p.head.slice(0, 12)}`]));
      const receipts = new Map<number, Receipt>();
      let receiptLookups = 0;

      const incremental: IncrementalDecideDeps = {
        mainSha: () => curMain,
        mainChangedFiles: (from, to) => (from === to ? new Set() : mainDelta),
        receiptFingerprint: (pr) => receiptFps.get(pr) ?? '',
      };

      const makeDeps = (): LandDeps => ({
        now: () => new Date('2026-12-01T07:15:00.000Z'),
        stateRoot,
        mode: 'shadow',
        slots: 2,
        listPrs: async () => prs,
        prNow: async (n) => prs.find((p) => p.number === n) ?? null,
        receipt: (pr, head) => {
          receiptLookups++;
          const r = receipts.get(pr);
          return r && r.head === head ? r : null;
        },
        olderReceiptHead: () => null,
        focused: () => ({ pass: 6, fail: 0 }),
        security: () => [],
        land: async () => ({ rc: 0, text: '' }),
        post: () => {},
        record: () => {},
        incremental,
      });

      // 1) Cold tick evaluates all 250 PRs.
      const cold = await tickLand(makeDeps());
      if (cold.incremental?.evaluated !== total || cold.incremental?.reused !== 0) {
        const msg = `cold mismatch: ${JSON.stringify(cold.incremental)}`;
        return { ok: false, diff: msg, reason: msg };
      }

      // 2) Warm tick mutates 3 PRs (head, main-touched-file, new receipt) + unrelated main file.
      const headPr = prs[headIdx]!;
      const mainPr = prs[mainIdx]!;
      const rcptPr = prs[rcptIdx]!;
      prs[headIdx] = { ...headPr, head: sha('b', headPr.number) };
      curMain = sha('m', ctx.seed * 10 + 2);
      mainDelta = new Set(['src/unrelated-main-change.ts', mainPr.files[0]!]);
      const green = makeReceipt(rcptPr.number, rcptPr.head);
      receipts.set(rcptPr.number, green);
      receiptFps.set(rcptPr.number, `green:${green.head.slice(0, 12)}:v2`);
      receiptLookups = 0;

      const warm = await tickLand(makeDeps());
      const lastTick = JSON.parse(readFileSync(join(stateRoot, 'land-graph', 'last-tick.json'), 'utf8')) as {
        phases: { decideMs: number };
        incremental: { evaluated: number; reused: number };
      };
      // 출처: 내부 문서 `CONDUCTOR` — LAND-DECIDE-INCREMENTAL done-when (decideMs p50 <= 60000)
      const decideUnderBudget = lastTick.phases.decideMs <= 60_000;
      if (warm.incremental?.evaluated !== 3 || warm.incremental?.reused !== 247 || receiptLookups !== 3 || !decideUnderBudget) {
        const msg = `warm mismatch: inc=${JSON.stringify(warm.incremental)} lookups=${receiptLookups} decideMs=${lastTick.phases.decideMs}`;
        return { ok: false, diff: msg, reason: msg };
      }

      // 3) Smart-merge push on a merge-conflict PR immediately flips graph status row to newHead.
      const conflictPr = prs[headIdx]!;
      const pushedHead = sha('c', conflictPr.number);
      appendLedger(stateRoot, {
        at: '2026-12-01T07:14:00.000Z',
        mode: 'live',
        pr: conflictPr.number,
        head: conflictPr.head,
        event: 'refused',
        cls: 'merge-conflict',
        why: 'gate refused this head: rc=3',
      });
      receipts.set(conflictPr.number, { ...makeReceipt(conflictPr.number, pushedHead), reusedFrom: conflictPr.head, reusedVia: 'own-diff' });
      receiptFps.set(conflictPr.number, `green:${pushedHead.slice(0, 12)}:sm`);

      const single = redecideSinglePr(
        { ...makeDeps(), mode: 'live' },
        { ...conflictPr, head: pushedHead },
        { trigger: 'smart-merge-push', now: new Date('2026-12-01T07:15:05.000Z') },
      );
      const rows = readLedger(stateRoot).filter((r) => !r.synthetic);
      const latest = new Map<number, (typeof rows)[number]>();
      for (const r of rows) if (r.event === 'decision' || r.event === 'refused' || r.event === 'landed') latest.set(r.pr, r);
      const projected = latest.get(conflictPr.number);
      // 출처: 내부 문서 `CONDUCTOR` — LAND-DECIDE-INCREMENTAL done-when (status flips within <= 3 min)
      const statusFast = single.elapsedMs <= 180_000;
      if (!projected || projected.head !== pushedHead || projected.action !== 'land' || !statusFast) {
        const msg = `single-pr status mismatch: projected=${JSON.stringify(projected)} single=${JSON.stringify(single)}`;
        return { ok: false, diff: msg, reason: msg };
      }

      ctx.recorder.event('land.decide.incremental', {
        seed: ctx.seed,
        engine: ctx.engine,
        warmEvaluated: warm.incremental.evaluated,
        warmReused: warm.incremental.reused,
        decideMs: lastTick.phases.decideMs,
        singleElapsedMs: single.elapsedMs,
        pushedHead: pushedHead.slice(0, 12),
        projectedAction: projected.action,
      });
      return { ok: true };
    },
  },
];
