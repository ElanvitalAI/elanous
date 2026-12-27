// CORE-FINDINGS-FIXTURE-CELL-OUT-OF-THE-CLAIM — Exclude fixture cells across every walked board from the atomic WIP check
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { workNextAcrossBoards, type WorkNextBoards } from '../../../kit/work-pull/board-walk.js';
import { loadPullPolicy } from '../../../kit/work-pull/policy.js';
import { addItem, listChecklist, setWriterIf, swapOwnerIf } from '../../../release-loop/checklist.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../../steward/space/work-next.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const EARLIER = '9.9.8';
const NEXT = '9.9.9';
const NOW = Date.parse('2026-12-25T06:00:00.000Z');
const SCOPES: Record<string, string> = { 'TC-1': 'TC', 'TC-2': 'TC', OP: 'OP' };

function withIsolatedLedger<T>(root: string, label: string, fn: () => T): T {
  const dir = mkdtempSync(join(root, `${label}-`));
  const prev = getElanousConfigDirOverride();
  const prevSource = getElanousConfigDirOverrideSource();
  setElanousConfigDir(dir);
  try {
    return fn();
  } finally {
    if (prev) setElanousConfigDir(prev, prevSource);
    else resetElanousConfigDir();
    rmSync(dir, { recursive: true, force: true });
  }
}

function boardDeps(version: string, overrides: Partial<WorkNextDeps> = {}): WorkNextDeps {
  return {
    now: () => NOW,
    version,
    policy: () => loadPullPolicy(),
    cells: () => listChecklist(version).items as readonly BoardCell[],
    scopeOf: (s) => SCOPES[s] ?? 'OP',
    lastActiveMs: () => NOW,
    swap: (id, input) => swapOwnerIf(version, id, input),
    setWriter: (id, input) => setWriterIf(version, id, input),
    ...overrides,
  };
}

function ownerOf(version: string, id: string): string | undefined {
  return listChecklist(version).items.find((c) => c.id === id)?.owner;
}

function writerOfCell(version: string, id: string): string | undefined {
  return listChecklist(version).items.find((c) => c.id === id)?.writer?.seat;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDINGS-FIXTURE-CELL-OUT-OF-THE-CLAIM',
    title: 'Exclude fixture cells across every walked board from the atomic WIP check',
    async run(ctx) {
      // Case 1: Direct two-board workNext with walkedVersions + real SQLite swapOwnerIf.
      // Earlier board holds all three fixture kinds for TC-1; next board holds two real cells.
      const c1 = withIsolatedLedger(ctx.universeRoot, 'direct-two-boards', () => {
        addItem(EARLIER, { id: 'P-1', title: 'fixture by id', owner: 'TC-1', doneCriterion: 'bun test x.test.ts passes' });
        addItem(EARLIER, { id: 'OTHER', title: 'fixture by bare suffix', owner: 'TC-1', doneCriterion: 'x.test.ts' });
        addItem(EARLIER, { id: 'COMMAND', title: 'fixture by done literal', owner: 'TC-1', doneCriterion: 'bun test x.test.ts passes' });
        addItem(NEXT, { id: 'REAL', title: 'real next-board cell', priority: 'P1', doneCriterion: 'bun test src/real.test.ts passes' });
        addItem(NEXT, { id: 'REAL-2', title: 'second real next-board cell', priority: 'P2', doneCriterion: 'bun test src/real2.test.ts passes' });

        const result = workNext('TC-1', boardDeps(NEXT, { walkedVersions: [EARLIER, NEXT] }));
        const repeated = workNext('TC-1', boardDeps(NEXT, { walkedVersions: [EARLIER, NEXT] }));
        const earlierOwners = listChecklist(EARLIER).items.map((c) => `${c.id}:${c.status}:${c.owner ?? ''}`).sort();
        const nextOwner = ownerOf(NEXT, 'REAL');
        const secondOwner = ownerOf(NEXT, 'REAL-2');
        return { result, repeated, earlierOwners, nextOwner, secondOwner };
      });
      ctx.recorder.event('fixture.direct-two-boards', { code: c1.result.code, repeatedCode: c1.repeated.code, cell: c1.result.code === 0 ? c1.result.cell.id : null, nextOwner: c1.nextOwner });
      if (
        c1.result.code !== 0
        || c1.result.cell.id !== 'REAL'
        || c1.repeated.code !== 4
        || c1.repeated.cell.id !== 'REAL'
        || c1.nextOwner !== 'TC-1'
        || c1.secondOwner !== undefined
        || c1.earlierOwners.join(',') !== 'COMMAND:yellow:TC-1,OTHER:yellow:TC-1,P-1:yellow:TC-1'
      ) {
        return simWorldFailure('Earlier-board fixtures blocked next-board real claim or were mutated', JSON.stringify(c1));
      }

      // Case 1b: A real cell held on the earlier board still blocks the next board's claim atomically.
      const c1Real = withIsolatedLedger(ctx.universeRoot, 'direct-real-blocks', () => {
        addItem(EARLIER, { id: 'REAL-OLD', title: 'real held cell', owner: 'TC-1', doneCriterion: 'bun test src/real-old.test.ts passes' });
        addItem(NEXT, { id: 'REAL', title: 'real next-board cell', priority: 'P1', doneCriterion: 'bun test src/real.test.ts passes' });
        const result = workNext('TC-1', boardDeps(NEXT, { walkedVersions: [EARLIER, NEXT] }));
        return { result, earlierOwner: ownerOf(EARLIER, 'REAL-OLD'), nextOwner: ownerOf(NEXT, 'REAL') };
      });
      ctx.recorder.event('fixture.direct-real-blocks', { code: c1Real.result.code, line: c1Real.result.line, nextOwner: c1Real.nextOwner ?? null });
      if (
        c1Real.result.code !== 4
        || c1Real.result.line !== 'WIP 1 — concurrent claim already holds REAL-OLD'
        || c1Real.earlierOwner !== 'TC-1'
        || c1Real.nextOwner !== undefined
      ) {
        return simWorldFailure('Real earlier-board cell did not block next-board claim', JSON.stringify(c1Real));
      }

      // Case 2: Shipped two-board walk (workNextAcrossBoards) with real SQLite claims.
      // (2a) Pre-existing fixture on earlier board stays while next board's real cell is claimed.
      const c2a = withIsolatedLedger(ctx.universeRoot, 'walk-two-boards', () => {
        addItem(EARLIER, { id: 'P-1', title: 'fixture by id', owner: 'TC-1', doneCriterion: 'bun test x.test.ts passes' });
        addItem(NEXT, { id: 'REAL', title: 'real next-board cell', priority: 'P1', doneCriterion: 'bun test src/real.test.ts passes' });
        const rows: Record<string, unknown>[] = [];
        const boards: WorkNextBoards = {
          versions: [EARLIER, NEXT],
          depsFor: (v) => boardDeps(v, { record: (row) => { rows.push(row); } }),
        };
        const result = workNextAcrossBoards('TC-1', boards);
        const skips = rows.filter((r) => r.outcome === 'fixture-skip').map((r) => `${String(r.version)}:${String(r.cell)}:${String(r.by)}`);
        return { result, skips, earlierOwner: ownerOf(EARLIER, 'P-1'), nextOwner: ownerOf(NEXT, 'REAL') };
      });
      ctx.recorder.event('fixture.walk-two-boards', { code: c2a.result.code, version: c2a.result.version, nextOwner: c2a.nextOwner });
      if (
        c2a.result.code !== 0
        || c2a.result.cell.id !== 'REAL'
        || c2a.result.version !== NEXT
        || c2a.result.versionReason !== `fallthrough: ${EARLIER} claimable 0`
        || c2a.earlierOwner !== 'TC-1'
        || c2a.nextOwner !== 'TC-1'
        || !c2a.skips.includes(`${EARLIER}:P-1:id`)
      ) {
        return simWorldFailure('Two-board walk did not fall through past earlier-board fixture', JSON.stringify(c2a));
      }

      // (2b) Cached-snapshot / concurrent fixture leak on earlier board right before SQLite claim on next board.
      const c2b = withIsolatedLedger(ctx.universeRoot, 'walk-concurrent-fixture', () => {
        addItem(EARLIER, { id: 'CUR-HELD', title: 'held by another hand', owner: 'TC-2', priority: 'P0', doneCriterion: 'bun test src/other.test.ts passes' });
        addItem(NEXT, { id: 'REAL', title: 'real next-board cell', priority: 'P1', doneCriterion: 'bun test src/real.test.ts passes' });
        const cachedEarlier = listChecklist(EARLIER).items as readonly BoardCell[];
        let injected = false;
        const boards: WorkNextBoards = {
          versions: [EARLIER, NEXT],
          depsFor: (v) => boardDeps(v, v === EARLIER
            ? { cells: () => cachedEarlier }
            : {
              swap: (id, input) => {
                if (!injected) {
                  injected = true;
                  addItem(EARLIER, { id: 'P-1', title: 'late leaked fixture', owner: 'TC-1', doneCriterion: 'bun test x.test.ts passes' });
                }
                return swapOwnerIf(v, id, input);
              },
            }),
        };
        const result = workNextAcrossBoards('TC-1', boards);
        return { result, earlierFixtureOwner: ownerOf(EARLIER, 'P-1'), nextOwner: ownerOf(NEXT, 'REAL') };
      });
      ctx.recorder.event('fixture.walk-concurrent-fixture', { code: c2b.result.code, nextOwner: c2b.nextOwner });
      if (
        c2b.result.code !== 0
        || c2b.result.cell.id !== 'REAL'
        || c2b.result.version !== NEXT
        || c2b.earlierFixtureOwner !== 'TC-1'
        || c2b.nextOwner !== 'TC-1'
      ) {
        return simWorldFailure('Late earlier-board fixture blocked two-board walk SQLite claim', JSON.stringify(c2b));
      }

      // (2c) Concurrent REAL cell on earlier board still blocks two-board walk SQLite claim.
      const c2c = withIsolatedLedger(ctx.universeRoot, 'walk-concurrent-real', () => {
        addItem(EARLIER, { id: 'CUR-HELD', title: 'held by another hand', owner: 'TC-2', priority: 'P0', doneCriterion: 'bun test src/other.test.ts passes' });
        addItem(NEXT, { id: 'REAL', title: 'real next-board cell', priority: 'P1', doneCriterion: 'bun test src/real.test.ts passes' });
        const cachedEarlier = listChecklist(EARLIER).items as readonly BoardCell[];
        let injected = false;
        const boards: WorkNextBoards = {
          versions: [EARLIER, NEXT],
          depsFor: (v) => boardDeps(v, v === EARLIER
            ? { cells: () => cachedEarlier }
            : {
              swap: (id, input) => {
                if (!injected) {
                  injected = true;
                  addItem(EARLIER, { id: 'REAL-RACE', title: 'real concurrent claim', owner: 'TC-1', doneCriterion: 'bun test src/real-race.test.ts passes' });
                }
                return swapOwnerIf(v, id, input);
              },
            }),
        };
        const result = workNextAcrossBoards('TC-1', boards);
        return { result, earlierRealOwner: ownerOf(EARLIER, 'REAL-RACE'), nextOwner: ownerOf(NEXT, 'REAL') };
      });
      ctx.recorder.event('fixture.walk-concurrent-real', { code: c2c.result.code, line: c2c.result.line, nextOwner: c2c.nextOwner ?? null });
      if (
        c2c.result.code !== 4
        || c2c.result.line !== 'WIP 1 — concurrent claim already holds REAL-RACE'
        || c2c.earlierRealOwner !== 'TC-1'
        || c2c.nextOwner !== undefined
      ) {
        return simWorldFailure('Concurrent real cell on earlier board failed to block two-board walk claim', JSON.stringify(c2c));
      }

      // Case 3: Shared-capacity seat (OP, capacity 6) across two walked boards with real SQLite setWriterIf.
      // 5 real writers + 1 fixture writer on earlier board allows claiming REAL-6 on next board; REAL-7 is then refused (6/6 real).
      const c3 = withIsolatedLedger(ctx.universeRoot, 'shared-seat-two-boards', () => {
        for (let i = 1; i <= 5; i++) {
          const id = `REAL-${i}`;
          addItem(EARLIER, { id, title: `real ${i}`, owner: 'OP', doneCriterion: `bun test src/real${i}.test.ts passes` });
          setWriterIf(EARLIER, id, { expectedOwner: 'OP', expectedWriter: null, to: 'OP', actor: 'OP', reason: 'seed writer' });
        }
        addItem(EARLIER, { id: 'P-1', title: 'fixture writer', owner: 'OP', doneCriterion: 'bun test x.test.ts passes' });
        setWriterIf(EARLIER, 'P-1', { expectedOwner: 'OP', expectedWriter: null, to: 'OP', actor: 'OP', reason: 'seed fixture writer' });
        addItem(NEXT, { id: 'REAL-6', title: 'real 6', owner: 'OP', priority: 'P0', doneCriterion: 'bun test src/real6.test.ts passes' });
        addItem(NEXT, { id: 'REAL-7', title: 'real 7', owner: 'OP', priority: 'P1', doneCriterion: 'bun test src/real7.test.ts passes' });

        const shippedPolicy = loadPullPolicy();
        const opPolicy = { ...shippedPolicy, ...(shippedPolicy.ownership ? { ownership: { ...shippedPolicy.ownership, split: false } } : {}) };
        const opDeps = () => boardDeps(NEXT, {
          walkedVersions: [EARLIER, NEXT],
          policy: () => opPolicy,
          isCoordinator: (s) => s === 'OP',
        });
        const sixth = workNext('OP', opDeps());
        const seventh = workNext('OP', opDeps());
        return {
          sixth,
          seventh,
          fixtureWriter: writerOfCell(EARLIER, 'P-1'),
          sixthWriter: writerOfCell(NEXT, 'REAL-6'),
          seventhWriter: writerOfCell(NEXT, 'REAL-7'),
        };
      });
      ctx.recorder.event('fixture.shared-seat-two-boards', {
        sixthCode: c3.sixth.code,
        seventhCode: c3.seventh.code,
        fixtureWriter: c3.fixtureWriter ?? null,
        sixthWriter: c3.sixthWriter ?? null,
        seventhWriter: c3.seventhWriter ?? null,
      });
      if (
        c3.sixth.code !== 0
        || c3.sixth.cell.id !== 'REAL-6'
        || c3.sixthWriter !== 'OP'
        || c3.fixtureWriter !== 'OP'
        || c3.seventh.code !== 4
        || c3.seventhWriter !== undefined
      ) {
        return simWorldFailure('Shared-seat cross-board fixture exclusion or real WIP cap failed', JSON.stringify(c3));
      }

      // Case 4: Mixed fixtures + real WIP across both boards — fixtures on both boards are ignored,
      // while the real cell held on the earlier board still blocks claiming the real cell on the next board.
      const c4 = withIsolatedLedger(ctx.universeRoot, 'mixed-fixtures-and-real', () => {
        addItem(EARLIER, { id: 'P-1', title: 'earlier fixture', owner: 'TC-1', doneCriterion: 'bun test x.test.ts passes' });
        addItem(EARLIER, { id: 'REAL-OLD', title: 'real earlier cell', owner: 'TC-1', doneCriterion: 'bun test src/real-old.test.ts passes' });
        addItem(NEXT, { id: 'OTHER', title: 'fixture on next board', owner: 'TC-1', doneCriterion: 'x.test.ts' });
        addItem(NEXT, { id: 'REAL', title: 'real next-board cell', priority: 'P1', doneCriterion: 'bun test src/real.test.ts passes' });
        const result = workNext('TC-1', boardDeps(NEXT, { walkedVersions: [EARLIER, NEXT] }));
        return {
          result,
          earlierFixtureOwner: ownerOf(EARLIER, 'P-1'),
          nextFixtureOwner: ownerOf(NEXT, 'OTHER'),
          nextOwner: ownerOf(NEXT, 'REAL'),
        };
      });
      ctx.recorder.event('fixture.mixed-fixtures-and-real', { code: c4.result.code, line: c4.result.line, nextOwner: c4.nextOwner ?? null });
      if (
        c4.result.code !== 4
        || c4.result.line !== 'WIP 1 — concurrent claim already holds REAL-OLD'
        || c4.earlierFixtureOwner !== 'TC-1'
        || c4.nextFixtureOwner !== 'TC-1'
        || c4.nextOwner !== undefined
      ) {
        return simWorldFailure('Mixed fixtures weakened real-cell WIP guard on earlier board', JSON.stringify(c4));
      }

      ctx.recorder.event('simkit.metric', { tasks: 6, completed: 6, calls: 7, hints: 0 });
      return { ok: true };
    },
  },
];
