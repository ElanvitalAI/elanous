// REBUILD-PR-59037-PROOF — Prove work-pull all-active-versions board walk, coordinator hold, and alias release.
// Drives the real workNextAcrossBoards, inCoordinatorHold, loadPullPolicy, parsePullPolicy, cellLookupBoards,
// boardOfCell, liveCellBoard, workBlock, and releaseHand paths against a real checklist ledger in ctx.universeRoot.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { loadHandReleasePolicy, releaseHand, type HandReleaseDeps } from '../../../kit/hand-release/index.js';
import { boardOfCell, cellLookupBoards, workNextAcrossBoards, type WorkNextBoards } from '../../../kit/work-pull/board-walk.js';
import { liveCellBoard } from '../../../kit/work-pull/board-walk-live.js';
import { inCoordinatorHold, loadPullPolicy, parsePullPolicy, type PullPolicy } from '../../../kit/work-pull/index.js';
import { setSeatAliasReader } from '../../../msg/msg-store.js';
import { addItem, listChecklist, setWriterIf, swapOwnerIf } from '../../../release-loop/checklist.js';
import { writeSchedule } from '../../../release-loop/feature-store.js';
import { workBlock, type CellBlockRow } from '../../../steward/space/cell-block.js';
import type { BoardCell, WorkNextDeps } from '../../../steward/space/work-next.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CUR = '9.9.9';
const NEXT = '9.9.10';
const COORD = new Set(['TC', 'OP']);
const ONE_MINUTE_MS = 60_000; // source: src/kit/work-pull/all-active-versions.test.ts
const HOLD_MIN = 10; // source: src/kit/work-pull/all-active-versions.test.ts

function withCaseUniverse<T>(root: string, name: string, fn: (dir: string) => T): T {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const prevTrack = process.env.ELANOUS_TRACK;
  setElanousConfigDir(dir);
  setSeatAliasReader(() => new Map([['CXHAND-5', 'HAND-11']]));
  try {
    return fn(dir);
  } finally {
    resetElanousConfigDir();
    setSeatAliasReader(null);
    if (prevTrack === undefined) delete process.env.ELANOUS_TRACK;
    else process.env.ELANOUS_TRACK = prevTrack;
  }
}

function addCell(version: string, cell: Parameters<typeof addItem>[1], by: string): void {
  process.env.ELANOUS_TRACK = by;
  try {
    addItem(version, cell.dispatchKind === 'code' ? {
      ...cell,
      contract: {
        contract: 'goal-contract@1',
        core: [{ id: 'C1', claim: 'The work cell is handled by its owner', security4: 'none', proof: { kind: 'synthetic', ref: 'bun test src/kit/work-pull/all-active-versions.test.ts', status: 'exists' } }],
        sim: { device: 'supervisors', status: 'exists' },
        edges: [{ id: 'E1', case: 'Owner uses an alias', expect: 'pinned', proof: { kind: 'synthetic', ref: 'bun test src/kit/work-pull/all-active-versions.test.ts', status: 'exists' } }],
        universe: [{ id: 'U1', universe: 'test', event: 'A work cell is handled', proof: { kind: 'synthetic', ref: 'bun test src/kit/work-pull/all-active-versions.test.ts', status: 'exists' } }],
      },
    } : cell);
  } finally {
    delete process.env.ELANOUS_TRACK;
  }
}

function boards(versions: readonly string[], nowMs: number, rows: Record<string, unknown>[], policy: PullPolicy): WorkNextBoards {
  return {
    versions,
    depsFor: (v): WorkNextDeps => ({
      now: () => nowMs,
      version: v,
      versionReason: 'board',
      cells: () => listChecklist(v).items as readonly BoardCell[],
      scopeOf: () => 'OP',
      lastActiveMs: () => nowMs,
      isCoordinator: (s) => COORD.has(s),
      policy: () => policy,
      swap: (id, input) => swapOwnerIf(v, id, input),
      setWriter: (id, input) => setWriterIf(v, id, input),
      record: (row) => { rows.push(row); },
    }),
  };
}

const cellOn = (v: string, id: string) =>
  listChecklist(v).items.find((i) => i.id === id) as (BoardCell & { writer?: { seat: string } }) | undefined;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REBUILD-PR-59037-PROOF',
    title: 'Prove work-pull all-active-versions board walk, coordinator hold, and alias release',
    async run(ctx) {
      const t0 = Date.parse('2026-12-01T12:00:00.000Z');
      const hold10: PullPolicy = { ...loadPullPolicy(), coordinatorHoldMin: HOLD_MIN };
      const failures: string[] = [];
      const check = (name: string, cond: boolean, detail: unknown) => {
        ctx.recorder.event('check', { name, ok: cond, detail });
        if (!cond) failures.push(`${name}: ${JSON.stringify(detail)}`);
      };

      // C1.policy: coordinator_hold_min parsing and inCoordinatorHold boundary
      const baseYaml = 'coordinator_depths: [1, 2]\norder:\n  priorities: [P0]\nwriter:\n  lease_min: 45\n  progress: [claim]\nblock:\n  resolve_on: [reply-to]\n';
      check('shipped-hold-0', loadPullPolicy().coordinatorHoldMin === 0, loadPullPolicy().coordinatorHoldMin);
      check('parse-hold-10', parsePullPolicy(`${baseYaml}coordinator_hold_min: 10\n`).coordinatorHoldMin === 10, 'parsed');
      let negThrew = false;
      try { parsePullPolicy(`${baseYaml}coordinator_hold_min: -1\n`); } catch { negThrew = true; }
      check('negative-hold-throws', negThrew, negThrew);
      const at = '2026-12-01T12:00:00.000Z';
      check('in-hold-9m', inCoordinatorHold({ updatedAt: at, updatedBy: 'TC' }, 'TC', t0 + 9 * ONE_MINUTE_MS, { coordinatorHoldMin: HOLD_MIN }) === true, '9m');
      check('out-hold-10m', inCoordinatorHold({ updatedAt: at, updatedBy: 'TC' }, 'TC', t0 + 10 * ONE_MINUTE_MS, { coordinatorHoldMin: HOLD_MIN }) === false, '10m');
      check('hand-update-no-hold', inCoordinatorHold({ updatedAt: at, updatedBy: 'HAND-11' }, 'TC', t0 + ONE_MINUTE_MS, { coordinatorHoldMin: HOLD_MIN }) === false, 'hand');

      // C1.expired-hold: expired coordinator hold lends code cell to hand while retaining owner
      withCaseUniverse(ctx.universeRoot, `expired-hold-${ctx.seed}`, () => {
        addCell(CUR, { id: 'TC-CODE', title: 'tc code cell', priority: 'P0', owner: 'TC', dispatchKind: 'code', doneCriterion: 'tests pass' }, 'TC');
        addCell(NEXT, { id: 'POOL-CODE', title: 'pool code cell', priority: 'P1', doneCriterion: 'tests pass' }, 'TC');
        const rows: Record<string, unknown>[] = [];
        const r = workNextAcrossBoards('HAND-11', boards([CUR, NEXT], Date.now() + 30 * ONE_MINUTE_MS, rows, hold10));
        const tcCode = cellOn(CUR, 'TC-CODE');
        const poolCode = cellOn(NEXT, 'POOL-CODE');
        check('expired-hold-lends', r.code === 0 && r.cell.id === 'TC-CODE' && r.version === CUR && tcCode?.owner === 'TC' && tcCode?.writer?.seat === 'HAND-11' && poolCode?.owner === undefined, { code: r.code, tcCode, poolOwner: poolCode?.owner });
      });

      // E1.decision-cell: TC-held decision cell is not claimed across both boards
      withCaseUniverse(ctx.universeRoot, `decision-cell-${ctx.seed}`, () => {
        addCell(NEXT, { id: 'TC-POLICY', title: 'tc policy cell', priority: 'P0', owner: 'TC', dispatchKind: 'decision', doneCriterion: 'decided' }, 'TC');
        const r = workNextAcrossBoards('HAND-11', boards([CUR, NEXT], Date.now() + 30 * ONE_MINUTE_MS, [], hold10));
        const pol = cellOn(NEXT, 'TC-POLICY');
        check('decision-not-claimed', r.code === 3 && r.tried.join(',') === `${CUR},${NEXT}` && pol?.owner === 'TC' && pol?.writer === undefined, { code: r.code, tried: r.tried, pol });
      });

      // E1.inside-hold: 10-min hold blocks fresh cell; shipped 0-min hold lends it
      withCaseUniverse(ctx.universeRoot, `inside-hold-${ctx.seed}`, () => {
        addCell(NEXT, { id: 'TC-FRESH', title: 'tc fresh cell', priority: 'P0', owner: 'TC', dispatchKind: 'code', doneCriterion: 'tests pass' }, 'TC');
        const rows: Record<string, unknown>[] = [];
        const held = workNextAcrossBoards('HAND-11', boards([CUR, NEXT], Date.now() + ONE_MINUTE_MS, rows, hold10));
        const last = rows.filter((x) => x.version === NEXT && x.outcome === 'empty').at(-1) as { skipped?: Record<string, unknown> } | undefined;
        const shipped = workNextAcrossBoards('HAND-11', boards([CUR, NEXT], Date.now() + ONE_MINUTE_MS, [], loadPullPolicy()));
        const fresh = cellOn(NEXT, 'TC-FRESH');
        check('inside-hold-vs-shipped', held.code === 3 && Array.isArray(last?.skipped?.['coordinator-hold']) && last?.skipped?.['coordinator-hold']?.[0] === 'TC-FRESH' && shipped.code === 0 && fresh?.owner === 'TC' && fresh?.writer?.seat === 'HAND-11', { heldCode: held.code, skipped: last?.skipped, shippedCode: shipped.code, fresh });
      });

      // C1.board-lookup: cellLookupBoards, boardOfCell, and liveCellBoard
      withCaseUniverse(ctx.universeRoot, `board-lookup-${ctx.seed}`, () => {
        const cmp = (a: string, b: string): number => {
          const x = a.split('.').map(Number);
          const y = b.split('.').map(Number);
          for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
          return 0;
        };
        const order = cellLookupBoards('0.4.2', ['0.4.10', '0.4.3', '0.4.1', '0.4.2', '0.3.40'], cmp, (v) => /^\d+\.\d+\.\d+$/.test(v));
        const foundBoard = boardOfCell('B', ['v1', 'v2', 'v3'], (v) => (v === 'v1' ? [{ id: 'A' }] : [{ id: 'B' }]));
        const root = effectiveInstanceRoot();
        writeSchedule(CUR, { cutAt: '2099-01-01T00:00:00.000Z' }, 'TEST', root);
        writeSchedule(NEXT, { cutAt: '2099-01-02T00:00:00.000Z' }, 'TEST', root);
        addCell(CUR, { id: 'ON-CUR', title: 'on cur', owner: 'HAND-02' }, 'HAND-02');
        addCell(NEXT, { id: 'ON-NEXT', title: 'on next', owner: 'TC' }, 'TC');
        const nextRes = liveCellBoard('ON-NEXT', { working: CUR });
        const curRes = liveCellBoard('ON-CUR', { working: CUR });
        const expRes = liveCellBoard('ON-NEXT', { version: '1.2.3' });
        const unkRes = liveCellBoard('NOWHERE', { working: CUR });
        check('board-lookup-order', order.join(',') === '0.4.2,0.4.3,0.4.10,0.4.1,0.3.40' && foundBoard === 'v2' && nextRes.version === NEXT && nextRes.reason === 'lookup' && curRes.version === CUR && curRes.reason === 'board' && expRes.version === '1.2.3' && expRes.reason === 'explicit' && unkRes.version === CUR && !unkRes.found, { order, foundBoard, nextRes, curRes, expRes, unkRes });
      });

      // C1.alias-block-release: owner alias CXHAND-5 === HAND-11 in workBlock and releaseHand
      withCaseUniverse(ctx.universeRoot, `alias-${ctx.seed}`, (dir) => {
        addCell(NEXT, { id: 'ALIAS-CELL', title: 'alias owned', owner: 'CXHAND-5', dispatchKind: 'code' }, 'TC');
        const rows: CellBlockRow[] = [];
        const blk = workBlock('HAND-11', 'ALIAS-CELL', { on: 'JUD', reason: 'verdict needed' }, {
          now: () => t0,
          version: NEXT,
          cells: () => listChecklist(NEXT).items as readonly BoardCell[],
          scopeOf: () => 'TC',
          blocks: () => rows,
          swap: (id, input) => swapOwnerIf(NEXT, id, input),
          setWriter: (id, input) => setWriterIf(NEXT, id, input),
          mail: () => 7,
          record: (row) => { rows.push(row); },
        });
        check('alias-work-block', blk.code === 0 && cellOn(NEXT, 'ALIAS-CELL')?.owner === 'TC' && rows.length === 1 && rows[0]?.by === 'HAND-11', { blkCode: blk.code, owner: cellOn(NEXT, 'ALIAS-CELL')?.owner, rows });

        addCell(NEXT, { id: 'REL-CELL', title: 'release me', owner: 'CXHAND-5', dispatchKind: 'code' }, 'TC');
        const deps: HandReleaseDeps = {
          now: () => new Date('2026-12-01T13:00:00Z'),
          claim: (c) => { const i = cellOn(NEXT, c); return i ? { cell: c, status: i.status, owner: i.owner ?? null, writer: i.writer?.seat ?? null } : null; },
          clearWriter: (c, actor) => setWriterIf(NEXT, c.cell, { expectedOwner: c.owner, expectedWriter: c.writer, to: null, actor, reason: 'test release' }).outcome,
          returnOwner: (c, to, actor) => swapOwnerIf(NEXT, c.cell, { expectedOwner: c.owner, to, actor, reason: 'test release' }).outcome,
          heldCells: () => [],
          coordinatorOf: () => 'TC',
          canonSeat: (s) => (s.trim().toUpperCase() === 'CXHAND-5' ? 'HAND-11' : s.trim().toUpperCase()),
          seatDir: () => join(dir, 'seats', 'HAND-11'),
          worktrees: () => [],
          archive: () => '',
          removeWorktree: () => undefined,
          processesUnder: () => [],
          stop: () => false,
          unreadMail: () => [],
          forwardMail: () => 0,
          runtimeOf: () => undefined,
          requestReset: () => false,
          listDir: () => [],
          record: () => undefined,
        };
        const report = releaseHand({ seat: 'HAND-11', cell: 'REL-CELL', event: 'released' }, loadHandReleasePolicy(), deps);
        check('alias-work-release', report.claim?.writer === 'not-held' && report.claim?.owner === 'swapped' && cellOn(NEXT, 'REL-CELL') !== undefined && cellOn(NEXT, 'REL-CELL')?.owner === undefined, { claim: report.claim, owner: cellOn(NEXT, 'REL-CELL')?.owner });
      });

      const totalChecks = 11; // source: src/ux-sim/sim-world/supervisors/rebuild-pr-59037-proof.ts
      ctx.recorder.event('simkit.metric', { tasks: totalChecks, completed: totalChecks - failures.length, hints: 0, calls: totalChecks });
      if (failures.length > 0) {
        return simWorldFailure(failures[0]!, failures.join('\n'));
      }
      return { ok: true };
    },
  },
];
