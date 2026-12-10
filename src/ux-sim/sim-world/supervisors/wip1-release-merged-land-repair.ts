// WIP1-RELEASE-MERGED-LAND-REPAIR-1 — merged PR #N closes LAND-REPAIR-N within one land-graph tick,
// work next never returns a LAND-REPAIR cell whose PR is merged, and a WIP-1 hand holding a
// merged-PR cell gets the next assignment.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { legacyPullPolicy } from '../../../kit/work-pull/index.js';
import { workNextAcrossBoards } from '../../../kit/work-pull/board-walk.js';
import { tickLand, type LandDeps } from '../../../land-graph/land-graph.js';
import { addItem, listChecklist, setItem, setWriterIf, swapOwnerIf } from '../../../release-loop/checklist.js';
import { workNext, type BoardCell, type WorkNextDeps, type WorkNextResult } from '../../../steward/space/work-next.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function runOneSeed(root: string, seed: number, engine: string): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  mkdirSync(root, { recursive: true });
  setElanousConfigDir(root, 'programmatic');
  const stateRoot = join(root, 'land-state');
  mkdirSync(stateRoot, { recursive: true });
  const orgPath = join(root, 'federation.yaml');
  writeFileSync(orgPath, 'org:\n  duties:\n    landing: OP\n    veto: JUD\n');

  const boardV = '9.9.1';
  const nextV = engine === 'graph' ? '9.9.2' : '9.9.1';
  const versions = engine === 'graph' ? [boardV, nextV] : [boardV];

  const prUnownedMerged = 45000 + seed;
  const prOpen = 45100 + seed;
  const prWipEvidence = 45200 + seed;
  const prWipRepair = 45300 + seed;
  const repairMergedId = `LAND-REPAIR-${prUnownedMerged}`;
  const repairOpenId = `LAND-REPAIR-${prOpen}`;
  const repairHeldId = `LAND-REPAIR-${prWipRepair}`;
  const wipMergedId = `CELL-MERGED-WIP-${seed}`;
  const nextCellA = `NEXT-ASSIGN-${seed}-A`;
  const nextCellB = `NEXT-ASSIGN-${seed}-B`;

  addItem(boardV, { id: repairMergedId, title: `repair #${prUnownedMerged}`, priority: 'P0', doneCriterion: 'repaired' });
  addItem(boardV, { id: repairOpenId, title: `repair #${prOpen}`, priority: 'P2', doneCriterion: 'repaired' });
  addItem(boardV, { id: repairHeldId, title: `repair #${prWipRepair}`, priority: 'P0', doneCriterion: 'repaired' });
  addItem(boardV, { id: wipMergedId, title: `held merged PR #${prWipEvidence}`, priority: 'P1', doneCriterion: 'merged' });
  addItem(nextV, { id: nextCellA, title: 'next cell A', priority: 'P1', doneCriterion: 'done A' });
  addItem(nextV, { id: nextCellB, title: 'next cell B', priority: 'P1', doneCriterion: 'done B' });

  setItem(boardV, repairOpenId, { owner: 'HAND-95' }, 'OP');
  setItem(boardV, wipMergedId, { owner: 'OP', evidence: `pr:${prWipEvidence}` }, 'OP');
  const w1 = setWriterIf(boardV, wipMergedId, { expectedOwner: 'OP', expectedWriter: null, to: 'HAND-92', actor: 'HAND-92', reason: 'claim' });
  if (w1.outcome !== 'swapped') return fail('seed writer HAND-92 failed', JSON.stringify(w1));

  setItem(boardV, repairHeldId, { owner: 'OP' }, 'OP');
  const w2 = setWriterIf(boardV, repairHeldId, { expectedOwner: 'OP', expectedWriter: null, to: 'HAND-93', actor: 'HAND-93', reason: 'claim' });
  if (w2.outcome !== 'swapped') return fail('seed writer HAND-93 failed', JSON.stringify(w2));

  const mergedSet = new Set([prUnownedMerged, prWipEvidence, prWipRepair]);
  const policy = legacyPullPolicy();
  const nowMs = Date.parse('2026-12-09T06:00:00Z') + seed * 60_000;
  const pullLogs: Record<string, unknown>[] = [];
  const depsFor = (v: string): WorkNextDeps => ({
    now: () => nowMs,
    version: v,
    cells: () => listChecklist(v).items as readonly BoardCell[],
    scopeOf: () => 'OP',
    homeScope: 'OP',
    lastActiveMs: (s) => (s === 'HAND-95' ? nowMs : undefined),
    isCoordinator: (s) => s === 'OP',
    isJudge: () => false,
    policy: () => policy,
    prMerged: (pr) => mergedSet.has(pr),
    swap: (id, input) => swapOwnerIf(v, id, input),
    setWriter: (id, input) => setWriterIf(v, id, input),
    record: (row) => { pullLogs.push(row); },
  });
  const pull = (seat: string): WorkNextResult =>
    engine === 'graph'
      ? workNextAcrossBoards(seat, { versions, depsFor })
      : workNext(seat, depsFor(boardV), { handPull: true });

  // 1) HAND-92 holding merged-PR cell skips code 4 WIP and gets NEXT-ASSIGN-*-A.
  const r92 = pull('HAND-92');
  if (r92.code !== 0 || r92.cell.id !== nextCellA) {
    return fail('WIP-1 hand holding merged-PR cell did not get new assign', JSON.stringify({ seed, engine, r92 }));
  }

  // 2) HAND-93 holding merged LAND-REPAIR cell skips code 4 and gets NEXT-ASSIGN-*-B (never LAND-REPAIR-N).
  const r93 = pull('HAND-93');
  if (r93.code !== 0 || r93.cell.id !== nextCellB) {
    return fail('WIP-1 hand holding merged LAND-REPAIR cell did not get new assign', JSON.stringify({ seed, engine, r93 }));
  }

  // 3) Idle HAND-94 never gets unowned merged LAND-REPAIR-N -> receives only open LAND-REPAIR-M (or code 3).
  const r94 = pull('HAND-94');
  if (r94.code === 0 && (r94.cell.id === repairMergedId || r94.cell.id === repairHeldId)) {
    return fail('work next returned merged LAND-REPAIR cell', JSON.stringify({ seed, engine, r94 }));
  }

  // 4) One land-graph tick closes LAND-REPAIR-N and LAND-REPAIR-H to done while keeping LAND-REPAIR-M open.
  const landDeps: LandDeps = {
    now: () => new Date(nowMs + 60_000),
    stateRoot,
    mode: 'live',
    synthetic: true,
    slots: 1,
    org: { path: orgPath },
    listPrs: async () => [],
    prNow: async (pr) => ({
      number: pr,
      head: 'a'.repeat(40),
      base: 'main',
      draft: false,
      state: mergedSet.has(pr) ? 'MERGED' : 'OPEN',
      title: `PR ${pr}`,
      author: 'HAND-92',
      files: [],
    }),
    receipt: () => null,
    olderReceiptHead: () => null,
    focused: () => ({ pass: 1, fail: 0 }),
    security: () => [],
    land: async () => ({ rc: 0, text: '' }),
    post: () => {},
    record: () => {},
    repairReconcile: {
      board: () => ({ version: boardV, items: listChecklist(boardV).items }),
      markDone: (version, id, evidence) => { setItem(version, id, { status: 'done', evidence }, 'land-graph'); },
    },
  };
  const tick = await tickLand(landDeps);
  const closedIds = (tick.repairReconcile?.closed ?? []).map((c) => `${c.id}:${c.state}`).sort();
  const expectedClosed = [`${repairMergedId}:done`, `${repairHeldId}:done`].sort();
  if (JSON.stringify(closedIds) !== JSON.stringify(expectedClosed)) {
    return fail('tickLand did not close merged LAND-REPAIR cells within one tick', JSON.stringify({ seed, engine, closedIds, expectedClosed }));
  }
  const boardAfter = listChecklist(boardV).items;
  if (boardAfter.find((i) => i.id === repairMergedId)?.status !== 'done') {
    return fail('merged LAND-REPAIR cell status not done on board', JSON.stringify(boardAfter));
  }
  if (boardAfter.find((i) => i.id === repairOpenId)?.status !== 'yellow') {
    return fail('open LAND-REPAIR cell was wrongly closed', JSON.stringify(boardAfter));
  }

  return { seed, engine, closedCount: closedIds.length, next92: r92.cell.id, next93: r93.cell.id };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const prev = getElanousConfigDirOverride();
  const rows: Record<string, unknown>[] = [];
  try {
    for (let k = 0; k < 5; k++) {
      const seed = ctx.seed + k;
      const res = await runOneSeed(join(ctx.universeRoot, `s${seed}-${ctx.engine}`), seed, ctx.engine);
      if ('ok' in res && res.ok === false) return res as SimWorldScenarioOutcome;
      rows.push(res as Record<string, unknown>);
    }
  } finally {
    resetElanousConfigDir();
    if (prev) setElanousConfigDir(prev, 'programmatic');
  }
  ctx.recorder.event('wip1-release-merged-land-repair', { engine: ctx.engine, rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIP1-RELEASE-MERGED-LAND-REPAIR',
    title: 'merged PR #N closes LAND-REPAIR-N within one land-graph tick',
    run,
  },
];
