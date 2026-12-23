// WORK-NEXT-PEEK-WRITES — `work next` peek follows normal traversal without modifying the ledger;
// peekDeps exposes no ledger-writing operations (including closeObsoleteRepair);
// federation KPI / DSP gate peek leaves landed-PR repair cells untouched, while a real pull closes each eligible one once.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { FALLBACK_HQ_GATE_POLICY } from '../../../kit/hq-query-gate/index.js';
import { createReadModel } from '../../../kit/hq-query-gate/read-model.js';
import { lookOnlyDeps, peekDeps, workNextAcrossBoards, type WorkNextBoards } from '../../../kit/work-pull/board-walk.js';
import { liveWorkNextBoards, liveWorkNextContext, type WorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { addItem, listChecklist, setItem, setWriterIf } from '../../../release-loop/checklist.js';
import type { WorkNextDeps } from '../../../steward/space/work-next.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const V = '9.9.9';

const openPr = (number: number) => ({
  number,
  title: `open #${number}`,
  headRefName: `x/open-${number}`,
  headRefOid: 'a'.repeat(40),
  isDraft: false,
  labels: [],
  updatedAt: new Date().toISOString(),
  files: [],
});

async function runSeed(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const prev = getElanousConfigDirOverride();
  const prevSource = getElanousConfigDirOverrideSource();
  const candidate = join(ctx.universeRoot, `s${ctx.seed}-${ctx.engine}`);
  const tempFallback = isInsideOpsRoot(candidate) ? mkdtempSync('/tmp/sim-work-next-peek-ledger-') : null;
  const root = tempFallback ?? candidate;
  mkdirSync(root, { recursive: true });
  setElanousConfigDir(root, 'programmatic');
  try {
    const prLanded = 990000 + ctx.seed * 10 + 1;
    const prOpen = 990000 + ctx.seed * 10 + 2;
    const repairLandedId = `LAND-REPAIR-${prLanded}`;
    const repairOpenId = `LAND-REPAIR-${prOpen}`;

    addItem(V, { id: repairLandedId, title: `repair #${prLanded}`, priority: 'P1', doneCriterion: 'tests pass' });
    setItem(V, repairLandedId, { status: 'yellow' }, 'sim');
    addItem(V, { id: repairOpenId, title: `repair #${prOpen}`, priority: 'P1', doneCriterion: 'tests pass' });
    setItem(V, repairOpenId, { status: 'yellow', owner: 'HAND-99' }, 'sim');
    setWriterIf(V, repairOpenId, { expectedOwner: 'HAND-99', expectedWriter: null, to: 'HAND-99', actor: 'HAND-99', reason: 'sim' });

    const now = Date.now();
    const makeCtx = (): WorkNextContext =>
      liveWorkNextContext(now, {
        readOpenPrs: () => [openPr(prOpen)],
        receipts: () => [],
        verdicts: () => [],
        lanes: () => undefined,
        active: () => new Map([['HAND-99', now]]),
        mergeLog: () => ({ log: `${'b'.repeat(40)}\tfix (#${prLanded})\n`, shallow: false }),
      });

    const boardsOf = (seat: string, wctx: WorkNextContext): WorkNextBoards => ({
      versions: [V],
      depsFor: (v: string): WorkNextDeps => ({
        ...liveWorkNextBoards(seat, { ctx: wctx, version: v }).depsFor(v),
        overlapAtClaim: undefined,
      }),
    });

    const leases = () => {
      const f = join(root, 'nexus', 'cell-writer-leases.jsonl');
      return existsSync(f) ? readFileSync(f, 'utf8') : '';
    };
    const snapshot = () => JSON.stringify({ checklist: listChecklist(V), leases: leases() });
    const statusOf = (id: string) => listChecklist(V).items.find((i) => i.id === id)?.status;

    // 1. peekDeps and lookOnlyDeps must not expose ledger-writing operations.
    const rawDeps = boardsOf('HAND-10', makeCtx()).depsFor(V);
    const peeked = peekDeps(rawDeps);
    const looked = lookOnlyDeps(rawDeps);
    const beforePeekDeps = snapshot();
    const landedCell = listChecklist(V).items.find((i) => i.id === repairLandedId)!;
    peeked.closeObsoleteRepair?.(landedCell as never, prLanded, 'merged');
    looked.closeObsoleteRepair?.(landedCell as never, prLanded, 'merged');
    peeked.swap(repairLandedId, { expectedOwner: null, to: 'HAND-10', actor: 'HAND-10', reason: 'peek' });
    if (snapshot() !== beforePeekDeps) {
      return simWorldFailure(`peekDeps/lookOnlyDeps modified ledger on seed ${ctx.seed}`);
    }

    // 2. work next peek and resident gate (KPI/DSP) must leave the ledger untouched.
    const beforeWalk = snapshot();
    const peekRes = workNextAcrossBoards('HAND-10', boardsOf('HAND-10', makeCtx()), { peek: true });
    if (peekRes.code !== 3) {
      return simWorldFailure(`expected peek code 3 when only repairs exist, got ${peekRes.code}`);
    }
    const gate = createReadModel({
      now: () => now,
      policy: () => FALLBACK_HQ_GATE_POLICY,
      makeCtx,
      stamp: () => JSON.stringify(listChecklist(V)),
      boards: (q, wctx) => boardsOf(q.seat, wctx),
      walk: workNextAcrossBoards,
      fact: () => {},
      recipeLine: () => '',
      msgList: () => ({ code: 0, stdout: '', stderr: '' }),
    });
    const gateRes = gate.run({ query: 'work-next', seat: 'HAND-10', json: false });
    if (gateRes.kind !== 'needs-cli') {
      return simWorldFailure(`expected gate needs-cli, got ${gateRes.kind}`);
    }
    if (snapshot() !== beforeWalk) {
      return simWorldFailure(`peek or resident gate modified ledger on seed ${ctx.seed}`);
    }
    if (statusOf(repairLandedId) !== 'yellow' || statusOf(repairOpenId) !== 'yellow') {
      return simWorldFailure(`repair cells changed status during peek: landed=${statusOf(repairLandedId)}, open=${statusOf(repairOpenId)}`);
    }

    // 3. Real pull closes eligible landed-PR repair cell exactly once, leaving open repair yellow.
    let closeCalls = 0;
    const realWalk = (seat: string) => {
      const wctx = makeCtx();
      const base = boardsOf(seat, wctx);
      return workNextAcrossBoards(seat, {
        versions: base.versions,
        depsFor: (v) => {
          const d = base.depsFor(v);
          return {
            ...d,
            ...(d.closeObsoleteRepair
              ? {
                  closeObsoleteRepair: (cell, pr, state) => {
                    closeCalls++;
                    return d.closeObsoleteRepair!(cell, pr, state);
                  },
                }
              : {}),
          };
        },
      });
    };

    const pull1 = realWalk('HAND-10');
    if (pull1.code !== 3) {
      return simWorldFailure(`expected real pull code 3, got ${pull1.code}`);
    }
    if (statusOf(repairLandedId) !== 'done' || statusOf(repairOpenId) !== 'yellow') {
      return simWorldFailure(`after first pull: landed=${statusOf(repairLandedId)}, open=${statusOf(repairOpenId)}`);
    }
    const pull2 = realWalk('HAND-11');
    if (pull2.code !== 3) {
      return simWorldFailure(`expected second pull code 3, got ${pull2.code}`);
    }
    if (closeCalls !== 1) {
      return simWorldFailure(`expected closeObsoleteRepair to run once across two pulls, got ${closeCalls}`);
    }

    // 4. With a claimable cell present, peek sees it without writing, and real pull claims it.
    const freeId = `FREE-PEEK-${ctx.seed}`;
    addItem(V, { id: freeId, title: 'free work', priority: 'P1', doneCriterion: 'tests pass' });
    const beforeFreePeek = snapshot();
    const freePeek = workNextAcrossBoards('HAND-10', boardsOf('HAND-10', makeCtx()), { peek: true });
    if (freePeek.code !== 0 || freePeek.cell.id !== freeId) {
      return simWorldFailure(`expected peek to see ${freeId}, got ${JSON.stringify(freePeek)}`);
    }
    if (snapshot() !== beforeFreePeek) {
      return simWorldFailure(`peek with claimable cell modified ledger on seed ${ctx.seed}`);
    }
    const freePull = realWalk('HAND-10');
    if (freePull.code !== 0 || freePull.cell.id !== freeId) {
      return simWorldFailure(`expected real pull to claim ${freeId}, got ${JSON.stringify(freePull)}`);
    }

    ctx.recorder.event('work-next-peek-writes', {
      seed: ctx.seed,
      engine: ctx.engine,
      closeCalls,
      landedStatus: statusOf(repairLandedId),
      openStatus: statusOf(repairOpenId),
      claimedFree: freePull.cell.id,
    });
    return { ok: true };
  } finally {
    if (prev === undefined) resetElanousConfigDir();
    else setElanousConfigDir(prev, prevSource ?? 'programmatic');
    if (tempFallback) rmSync(tempFallback, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WORK-NEXT-PEEK-WRITES',
    title: 'work next peek never modifies the ledger while real pull closes landed-PR repair cells once',
    run: runSeed,
  },
];
