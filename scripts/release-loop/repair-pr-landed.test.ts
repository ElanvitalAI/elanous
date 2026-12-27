import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../src/elanous-config-dir.js';
import { legacyPullPolicy } from '../../src/kit/work-pull/index.js';
import { tickLand, type LandDeps } from '../../src/land-graph/land-graph.js';
import { addItem, listChecklist, setItem, setWriterIf, swapOwnerIf } from '../../src/release-loop/checklist.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../src/steward/space/work-next.js';
import { repairLandingEventFromGhJson } from './gate-repair-node.js';
import {
  reconcileMergedLandRepairCells,
  RepairLandingHeadMismatchError,
  RepairLandingRecoveryExhaustedError,
  waitForRepairPrLanded,
} from './repair-pr-landed.js';

const event = { schema: 1 as const, prNumber: 80421, repairRunId: 'repair-run-recover', head: 'a'.repeat(40),
  mergeSha: 'b'.repeat(40), base: 'main', mergedAt: '2026-11-07T00:00:00.000Z' };

test('accepts only a same-run PR confirmed merged into main during receipt recovery', () => {
  const common = { title: 'RLA-GATE-REPAIR repair-run-recover 0.3.7: src/release/test.ts', headRefOid: event.head,
    baseRefName: 'main', mergeCommit: { oid: event.mergeSha }, mergedAt: event.mergedAt };
  expect(repairLandingEventFromGhJson(JSON.stringify({ ...common, state: 'OPEN' }), event.prNumber, event.repairRunId)).toBeUndefined();
  expect(repairLandingEventFromGhJson(JSON.stringify({ ...common, state: 'MERGED' }), event.prNumber, event.repairRunId)).toEqual(event);
  expect(() => repairLandingEventFromGhJson(JSON.stringify({ ...common, state: 'MERGED', baseRefName: 'release' }),
    event.prNumber, event.repairRunId)).toThrow('missing its head, main base');
  expect(() => repairLandingEventFromGhJson(JSON.stringify({ ...common, state: 'MERGED', title: 'other PR' }),
    event.prNumber, event.repairRunId)).toThrow('title/run identity mismatch');
});

test('repairs a missing landing receipt from the merged PR and publishes it for the waiting run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-pr-landed-recover-'));
  let attempts = 0;
  try {
    const recovered = await waitForRepairPrLanded(event.prNumber, { root, repairRunId: event.repairRunId,
      recoveryIntervalMs: 2, recover: async () => {
        attempts++;
        if (attempts === 1) throw new Error('transient GitHub query failure');
        return event;
      } });
    expect(recovered).toEqual(event);
    expect(attempts).toBe(2);
    expect(await Bun.file(join(root, 'release', 'repair-pr-landings', `${event.prNumber}.json`)).json()).toEqual(event);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('exhausted landing recovery rejects so the graph can enter its HITL recovery node', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-pr-landed-exhausted-'));
  let attempts = 0;
  try {
    await expect(waitForRepairPrLanded(event.prNumber, { root, repairRunId: event.repairRunId,
      recoveryIntervalMs: 2, maxRecoveryFailures: 2, recover: async () => {
        attempts++;
        throw new Error('persistent GitHub query failure');
      } })).rejects.toThrow('landing recovery exhausted after 2 attempts');
    expect(attempts).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rejects a recovered receipt with a different inspected head before persisting it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-pr-landed-wrong-head-'));
  let attempts = 0;
  try {
    await expect(waitForRepairPrLanded(event.prNumber, { root, repairRunId: event.repairRunId, expectedHead: 'c'.repeat(40),
      recoveryIntervalMs: 2, maxRecoveryFailures: 2, recover: async () => { attempts++; return event; } }))
      .rejects.toBeInstanceOf(RepairLandingHeadMismatchError);
    expect(attempts).toBe(1);
    expect(await Bun.file(join(root, 'release', 'repair-pr-landings', `${event.prNumber}.json`)).exists()).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('retries watcher setup failures and exhausts into the HITL recovery disposition', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-pr-landed-watcher-failure-'));
  let watchAttempts = 0;
  let recoveryAttempts = 0;
  try {
    await expect(waitForRepairPrLanded(event.prNumber, { root, repairRunId: event.repairRunId,
      recoveryIntervalMs: 2, maxRecoveryFailures: 2,
      watchDirectory: () => { watchAttempts++; throw new Error('injected receipt watcher filesystem error'); },
      recover: async () => { recoveryAttempts++; return undefined; },
    })).rejects.toBeInstanceOf(RepairLandingRecoveryExhaustedError);
    expect(watchAttempts).toBeGreaterThanOrEqual(2);
    expect(recoveryAttempts).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('reconcile closes only the confirmed merge when another PR state is unavailable', async () => {
  const writes: Array<{ version: string; id: string; evidence: string }> = [];
  const result = await reconcileMergedLandRepairCells({
    board: () => ({ version: '9.9.9', items: [
      { id: 'LAND-REPAIR-111', status: 'yellow' },
      { id: 'LAND-REPAIR-222', status: 'yellow' },
    ] }),
    prStatus: (pr) => pr === 111 ? { state: 'MERGED' } : null,
    markDone: (version, id, evidence) => { writes.push({ version, id, evidence }); },
  });
  expect(writes).toEqual([{ version: '9.9.9', id: 'LAND-REPAIR-111', evidence: 'pr:111\nmerged:#111' }]);
  expect(result.outcomes.map(({ id, state, action }) => ({ id, state, action }))).toEqual([
    { id: 'LAND-REPAIR-111', state: 'done', action: 'closed' },
    { id: 'LAND-REPAIR-222', state: 'unknown', action: 'unchanged' },
  ]);
});

test('fake PR-status read reports #N merged and one reconcile tick returns LAND-REPAIR-N with state done', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-cell-reconcile-'));
  const prev = getElanousConfigDirOverride();
  try {
    setElanousConfigDir(root, 'programmatic');
    const v = '9.9.1';
    addItem(v, { id: 'LAND-REPAIR-41001', title: 'repair merged PR #41001', priority: 'P0', doneCriterion: 'repaired' });
    addItem(v, { id: 'LAND-REPAIR-41002', title: 'repair open PR #41002', priority: 'P0', doneCriterion: 'repaired' });

    const fakePrStatuses = new Map<number, { state: string }>([
      [41001, { state: 'MERGED' }],
      [41002, { state: 'OPEN' }],
    ]);

    const tick = await reconcileMergedLandRepairCells({
      board: () => ({ version: v, items: listChecklist(v).items }),
      prStatus: async (pr) => fakePrStatuses.get(pr) ?? null,
      markDone: (version, id, evidence) => { setItem(version, id, { status: 'done', evidence }, 'land-graph'); },
    });

    expect(tick.closed).toEqual([
      { id: 'LAND-REPAIR-41001', pr: 41001, state: 'done', action: 'closed', why: 'PR #41001 is MERGED' },
    ]);
    expect(tick.outcomes).toEqual([
      { id: 'LAND-REPAIR-41001', pr: 41001, state: 'done', action: 'closed', why: 'PR #41001 is MERGED' },
      { id: 'LAND-REPAIR-41002', pr: 41002, state: 'open', action: 'unchanged', why: 'PR #41002 is OPEN' },
    ]);
    const items = listChecklist(v).items;
    expect(items.find((i) => i.id === 'LAND-REPAIR-41001')?.status).toBe('done');
    expect(items.find((i) => i.id === 'LAND-REPAIR-41002')?.status).toBe('yellow');
  } finally {
    resetElanousConfigDir();
    if (prev) setElanousConfigDir(prev, 'programmatic');
    rmSync(root, { recursive: true, force: true });
  }
});

test('tickLand closes LAND-REPAIR-N within one land-graph tick and workNext skips merged LAND-REPAIR while releasing WIP-1', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-cell-tickland-wip1-'));
  const prev = getElanousConfigDirOverride();
  try {
    setElanousConfigDir(root, 'programmatic');
    const stateRoot = join(root, 'land-state');
    mkdirSync(stateRoot, { recursive: true });
    const orgPath = join(root, 'federation.yaml');
    writeFileSync(orgPath, 'org:\n  duties:\n    landing: OP\n    veto: JUD\n');
    const v = '9.9.2';
    addItem(v, { id: 'LAND-REPAIR-42001', title: 'repair #42001', priority: 'P0', doneCriterion: 'repaired' });
    addItem(v, { id: 'LAND-REPAIR-42002', title: 'held repair #42002', priority: 'P0', doneCriterion: 'repaired' });
    addItem(v, { id: 'CELL-MERGED-WIP', title: 'hand cell whose PR #42003 merged', priority: 'P1', doneCriterion: 'merged' });
    addItem(v, { id: 'NEXT-WORK-1', title: 'fresh ready work', priority: 'P1', doneCriterion: 'done' });
    setItem(v, 'CELL-MERGED-WIP', { owner: 'OP', evidence: 'pr:42003' }, 'OP');
    expect(setWriterIf(v, 'CELL-MERGED-WIP', { expectedOwner: 'OP', expectedWriter: null, to: 'HAND-92', actor: 'HAND-92', reason: 'claim' }).outcome).toBe('swapped');
    setItem(v, 'LAND-REPAIR-42002', { owner: 'OP' }, 'OP');
    expect(setWriterIf(v, 'LAND-REPAIR-42002', { expectedOwner: 'OP', expectedWriter: null, to: 'HAND-93', actor: 'HAND-93', reason: 'claim' }).outcome).toBe('swapped');

    const policy = legacyPullPolicy();
    const merged = new Set([42001, 42002, 42003]);
    const mkDeps = (): WorkNextDeps => ({
      now: () => Date.parse('2026-12-09T06:00:00Z'),
      version: v,
      cells: () => listChecklist(v).items as readonly BoardCell[],
      scopeOf: () => 'OP',
      homeScope: 'OP',
      lastActiveMs: () => undefined,
      isCoordinator: (s) => s === 'OP',
      isJudge: () => false,
      policy: () => policy,
      prMerged: (pr) => merged.has(pr),
      swap: (id, input) => swapOwnerIf(v, id, input),
      setWriter: (id, input) => setWriterIf(v, id, input),
    });

    // Even BEFORE tickLand runs, workNext never returns merged LAND-REPAIR-42001/42002,
    // and both WIP-1 hands holding merged-PR cells immediately receive NEXT-WORK-1 / 일감 0 rather than code 4 WIP.
    const r93 = workNext('HAND-93', mkDeps(), { handPull: true });
    expect(r93.code).toBe(0);
    if (r93.code === 0) expect(r93.cell.id).toBe('NEXT-WORK-1');

    // HAND-92 holding CELL-MERGED-WIP (pr:42003 merged) also releases WIP-1; no unclaimed non-merged cells left -> exit 3 (never LAND-REPAIR-42001).
    const r92 = workNext('HAND-92', mkDeps(), { handPull: true });
    expect(r92.code).toBe(3);

    // One land-graph tick sees #42001/#42002 merged and marks both LAND-REPAIR cells done on the board.
    const landDeps: LandDeps = {
      now: () => new Date('2026-12-09T06:01:00Z'),
      stateRoot,
      mode: 'live',
      synthetic: true,
      slots: 1,
      org: { path: orgPath },
      listPrs: async () => [],
      prNow: async (pr) => (merged.has(pr) ? { number: pr, head: 'a'.repeat(40), base: 'main', draft: false, state: 'MERGED', title: `PR ${pr}`, author: 'HAND-92', files: [] } : null),
      receipt: () => null,
      olderReceiptHead: () => null,
      focused: () => ({ pass: 1, fail: 0 }),
      security: () => [],
      land: async () => ({ rc: 0, text: '' }),
      post: () => {},
      record: () => {},
      repairReconcile: {
        board: () => ({ version: v, items: listChecklist(v).items }),
        markDone: (version, id, evidence) => { setItem(version, id, { status: 'done', evidence }, 'land-graph'); },
      },
    };
    const tick = await tickLand(landDeps);
    expect(tick.repairReconcile?.closed.map((c) => [c.id, c.state])).toEqual([
      ['LAND-REPAIR-42001', 'done'],
      ['LAND-REPAIR-42002', 'done'],
    ]);
    const finalItems = listChecklist(v).items;
    expect(finalItems.find((i) => i.id === 'LAND-REPAIR-42001')?.status).toBe('done');
    expect(finalItems.find((i) => i.id === 'LAND-REPAIR-42002')?.status).toBe('done');
  } finally {
    resetElanousConfigDir();
    if (prev) setElanousConfigDir(prev, 'programmatic');
    rmSync(root, { recursive: true, force: true });
  }
});
