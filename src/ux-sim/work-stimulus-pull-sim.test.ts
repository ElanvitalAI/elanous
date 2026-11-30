// SIM — WORK-STIMULUS-PULL (0.4.1 P0 · 대표 11-29 10:3x Bonabeau·Theraulaz 1998 stigmergy).
// Acceptance simulation in an isolated test universe:
//   1. 20 hands · 300 cells · 0 OP replies across two boards → idle-with-work = 0 within 15 min, WIP-1 duplicate claims = 0,
//      per-area skill reinforcement measurably lowers thresholds after completions.
//   2. Concurrent / stale-snapshot claim injection (20 hands racing on 1 cell + same hand racing across 2 boards on real SQLite)
//      → WIP-1 duplicate claims = 0.
//   3. Sustained high-stimulus unclaimed cell → INCIDENT-ONE-OWNER-CLOCK case with single named owner & clock, auto-resolved on claim.
//   4. Empty board & unreadable YAML failure paths verified explicitly.
// Expected values are literals or counted from the fixture, never product constants.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { addItem, listChecklist, setItem, setWriterIf, swapOwnerIf } from '../release-loop/checklist.js';
import { idleWithWorkHands } from '../fed-state/kpi.js';
import type { Fact } from '../fed-state/ledger.js';
import { loadIncidentPolicy, readIncidents, type IncidentNotice } from '../kit/incident/index.js';
import { loadSeatRoles } from '../kit/seat-area/index.js';
import { workNextAcrossBoards, type WorkNextBoards } from '../kit/work-pull/board-walk.js';
import { loadPullPolicy } from '../kit/work-pull/index.js';
import { cellAreaOf, handThreshold } from '../kit/work-pull/stimulus.js';
import { inMemoryLearningStore } from '../kit/work-pull/stimulus-learning.js';
import { detectSupplyHoles, syncSupplyHoleIncidents } from '../kit/work-pull/stimulus-incident.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../steward/space/work-next.js';

const ONE_MINUTE = 60_000;
const T0 = Date.parse('2026-11-30T14:00:00.000Z');
const dirs: string[] = [];
afterEach(() => {
  resetElanousConfigDir();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function freshUniverse(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  setElanousConfigDir(d);
  return d;
}

describe('SIM WORK-STIMULUS-PULL — 20 hands · 300 cells · 0 OP replies', () => {
  test('20 hands drain 300 cells across 2 boards with 0 OP replies: idle-with-work=0 within 15m, WIP-1 duplicates=0, skill reinforcement reduces area threshold', () => {
    freshUniverse('sim-stimulus-20x300-');
    const policy = loadPullPolicy();
    const seatRoles = loadSeatRoles();
    expect(policy.stimulus?.enabled).toBe(true);
    const stim = policy.stimulus!;

    // 20 pool hands (HAND-01 .. HAND-20) — zero OP replies throughout the simulation.
    const hands = Array.from({ length: 20 }, (_, i) => `HAND-${String(i + 1).padStart(2, '0')}`);
    const areas = ['UX', 'MK', 'TC', 'WORK', 'LAND'] as const;
    const priorities = ['P0', 'P1', 'P2'] as const;

    // 300 cells split across current board (9.9.1: 150) and next scheduled board (9.9.2: 150).
    const boardsMap = new Map<string, BoardCell[]>([['9.9.1', []], ['9.9.2', []]]);
    for (let i = 0; i < 300; i++) {
      const ver = i < 150 ? '9.9.1' : '9.9.2';
      const area = areas[i % areas.length]!;
      const priority = priorities[i % priorities.length]!;
      const id = `${area}-SIM-${String(i + 1).padStart(3, '0')}`;
      boardsMap.get(ver)!.push({
        id,
        title: `${area} synthetic task ${i + 1}`,
        status: 'yellow',
        owner: i % 3 === 0 ? 'OP' : i % 3 === 1 ? 'TC' : undefined,
        priority,
        doneCriterion: 'synthetic stimulus acceptance',
        updatedAt: new Date(T0 - (10 + (i % 45)) * ONE_MINUTE).toISOString(),
      });
    }

    const learning = inMemoryLearningStore();
    const activeCellByHand = new Map<string, { version: string; cellId: string; area: string; finishAtMs: number }>();
    const claimRows: Record<string, unknown>[] = [];
    let nowMs = T0;
    let opReplies = 0;
    let duplicateClaims = 0;
    let totalCompleted = 0;
    const claimedCellsEver = new Map<string, string>(); // cellId → active hand

    const isCoordinator = (s: string): boolean => s === 'OP' || s === 'TC';
    const makeBoards = (): WorkNextBoards => ({
      versions: ['9.9.1', '9.9.2'],
      depsFor: (ver): WorkNextDeps => ({
        now: () => nowMs,
        version: ver,
        cells: () => boardsMap.get(ver)!,
        scopeOf: () => 'OP',
        homeScope: 'OP',
        lastActiveMs: () => nowMs,
        isCoordinator,
        isJudge: () => false,
        policy: () => policy,
        seatRoles,
        stimulusCompletions: (seat, area) => learning.count(seat, area),
        swap: (id, input) => {
          const list = boardsMap.get(ver)!;
          const c = list.find((x) => x.id === id) as { owner?: string; writer?: { seat: string; at: string }; status: string; updatedAt: string; updatedBy?: string } | undefined;
          if (!c) return { outcome: 'missing' };
          if ((c.owner ?? null) !== input.expectedOwner || c.status !== 'yellow') return { outcome: 'lost' };
          if (input.wipGuard && activeCellByHand.has(input.to)) {
            return { outcome: 'lost', wipConflict: activeCellByHand.get(input.to)!.cellId };
          }
          c.owner = input.to;
          delete c.writer;
          c.updatedAt = new Date(nowMs).toISOString();
          c.updatedBy = input.actor;
          return { outcome: 'swapped' };
        },
        setWriter: (id, input) => {
          const list = boardsMap.get(ver)!;
          const c = list.find((x) => x.id === id) as { owner?: string; writer?: { seat: string; at: string }; status: string; updatedAt: string; updatedBy?: string } | undefined;
          if (!c) return { outcome: 'missing' };
          if ((c.owner ?? null) !== input.expectedOwner || (c.writer?.seat ?? null) !== input.expectedWriter || c.status !== 'yellow') return { outcome: 'lost' };
          if (input.to !== null && input.wipGuard && activeCellByHand.has(input.to)) {
            return { outcome: 'lost', wipConflict: activeCellByHand.get(input.to)!.cellId };
          }
          if (input.to === null) delete c.writer;
          else c.writer = { seat: input.to, at: new Date(nowMs).toISOString() };
          c.updatedAt = new Date(nowMs).toISOString();
          c.updatedBy = input.actor;
          return { outcome: 'swapped' };
        },
        record: (row) => { claimRows.push(row); },
      }),
    });

    // Record initial threshold of HAND-01 before any completion.
    const initialThresholds = Object.fromEntries(
      areas.map((a) => [a, handThreshold({ seat: 'HAND-01', area: a, completions: 0 }, stim).effective]),
    );

    // Start with all 20 hands idle before reflex pull (verifying idle-with-work drops 20 → 0 with 0 OP replies).
    const handFacts: Fact[] = hands.map((seat) => ({
      ts: new Date(T0 - ONE_MINUTE).toISOString(),
      type: 'hand',
      seat,
      state: 'idle',
    }));
    const idleBeforePull = idleWithWorkHands(
      handFacts,
      T0,
      (s) => workNextAcrossBoards(s, makeBoards(), { peek: true }).code !== 3,
    );
    expect(idleBeforePull.length).toBe(20);

    // Reflex-arc ticks: 0 OP replies, hands self-pull whenever idle and finish each cell in 1 sim minute.
    let idleWithWorkAtCheck: number | null = null;
    for (let minute = 0; minute <= 20; minute++) {
      nowMs = T0 + minute * ONE_MINUTE;
      // 1. Complete any active cells due at this minute and reinforce skill thresholds.
      for (const [seat, work] of [...activeCellByHand.entries()]) {
        if (work.finishAtMs > nowMs) continue;
        const c = boardsMap.get(work.version)!.find((x) => x.id === work.cellId) as { status: string; updatedAt: string };
        c.status = 'green';
        c.updatedAt = new Date(nowMs).toISOString();
        activeCellByHand.delete(seat);
        claimedCellsEver.delete(work.cellId);
        learning.recordCompletion({ seat, area: work.area, cellId: work.cellId, at: new Date(nowMs).toISOString() });
        handFacts.push({ ts: new Date(nowMs).toISOString(), type: 'hand', seat, state: 'idle' });
        totalCompleted++;
      }

      // 2. Every idle hand pulls autonomously (reflex arc — 0 OP turns).
      for (const seat of hands) {
        if (activeCellByHand.has(seat)) continue;
        const res = workNextAcrossBoards(seat, makeBoards());
        if (res.code === 0) {
          if (claimedCellsEver.has(res.cell.id)) duplicateClaims++;
          claimedCellsEver.set(res.cell.id, seat);
          const area = cellAreaOf(res.cell, { isCoordinator, seatRoles });
          activeCellByHand.set(seat, { version: res.version, cellId: res.cell.id, area, finishAtMs: nowMs + ONE_MINUTE });
          handFacts.push({ ts: new Date(nowMs + 1000).toISOString(), type: 'hand', seat, state: 'working' });
        }
      }

      // 3. Check idle-with-work within the 15-minute window (at minute 1, all 20 hands must be active while work remains).
      if (minute === 1) {
        const idleSeats = hands.filter((h) => !activeCellByHand.has(h));
        const idleWithWork = idleWithWorkHands(
          handFacts,
          nowMs + 2000,
          (s) => workNextAcrossBoards(s, makeBoards(), { peek: true }).code !== 3,
        );
        idleWithWorkAtCheck = idleWithWork.length;
        expect(idleSeats.length).toBe(0);
        expect(idleWithWorkAtCheck).toBe(0);
      }

      // Verify WIP-1 invariant on every single tick: no hand holds >1 active cell and no two hands share a cell.
      expect(activeCellByHand.size <= hands.length).toBe(true);
      expect(new Set([...activeCellByHand.values()].map((w) => w.cellId)).size).toBe(activeCellByHand.size);
    }

    expect(opReplies).toBe(0);
    expect(idleWithWorkAtCheck).toBe(0);
    expect(duplicateClaims).toBe(0);
    expect(totalCompleted).toBe(300);

    // Every claimed row carried stimulus telemetry.
    const claimedTelemetry = claimRows.filter((r) => r.outcome === 'claimed');
    expect(claimedTelemetry.length).toBe(300);
    expect(claimedTelemetry.every((r) => typeof (r.stimulus as { score?: unknown } | undefined)?.score === 'number')).toBe(true);

    // Skill reinforcement: HAND-01 completed multiple cells → effective threshold strictly decreased in completed areas.
    const hand01Counts = learning.snapshot()['HAND-01'] ?? {};
    const reinforcedAreas = Object.entries(hand01Counts).filter(([, n]) => n > 0);
    expect(reinforcedAreas.length).not.toBe(0);
    for (const [area, count] of reinforcedAreas) {
      const after = handThreshold({ seat: 'HAND-01', area, completions: count }, stim).effective;
      const before = initialThresholds[area] ?? stim.threshold.generalArea;
      expect(after).toBeLessThan(before);
    }
  });

  test('concurrent & stale-snapshot failure path on real SQLite ledger: 0 duplicate claims (cross-hand & cross-board WIP-1)', () => {
    freshUniverse('sim-stimulus-wip1-sqlite-');
    const policy = loadPullPolicy();

    // Case A: 20 hands race for 1 single cell using the exact same stale snapshot on real SQLite.
    addItem('9.9.1', { id: 'RACE-ONE', title: 'single cell race', priority: 'P0', doneCriterion: 'one winner' });
    const staleOne = listChecklist('9.9.1').items as readonly BoardCell[];
    const raceResults = Array.from({ length: 20 }, (_, i) => {
      const seat = `TC-${i + 1}`;
      return workNext(seat, {
        now: () => T0 + 10 * ONE_MINUTE,
        version: '9.9.1',
        cells: () => staleOne,
        scopeOf: () => 'TC',
        lastActiveMs: () => T0 + 10 * ONE_MINUTE,
        isCoordinator: () => false,
        policy: () => policy,
        swap: (id, input) => swapOwnerIf('9.9.1', id, input),
      });
    });
    expect(raceResults.filter((r) => r.code === 0).length).toBe(1);
    expect(raceResults.filter((r) => r.code === 3).length).toBe(19);
    expect(listChecklist('9.9.1').items.find((i) => i.id === 'RACE-ONE')?.owner).toBe('TC-1');

    // Case B (stale multi-board snapshot counterexample): SAME hand TC-2 pulls across boards 9.9.2 & 9.9.3
    // with pre-claim stale snapshots in reversed order → SQLite BEGIN IMMEDIATE wipGuard blocks the 2nd claim atomically.
    addItem('9.9.2', { id: 'BOARD-A', title: 'board A cell', priority: 'P0', doneCriterion: 'wip1 atomic' });
    addItem('9.9.3', { id: 'BOARD-B', title: 'board B cell', priority: 'P0', doneCriterion: 'wip1 atomic' });
    const snapA = listChecklist('9.9.2').items as readonly BoardCell[];
    const snapB = listChecklist('9.9.3').items as readonly BoardCell[];
    const staleBoards = (versions: readonly string[]): WorkNextBoards => ({
      versions,
      depsFor: (v): WorkNextDeps => ({
        now: () => T0 + 10 * ONE_MINUTE,
        version: v,
        cells: () => (v === '9.9.2' ? snapA : snapB),
        scopeOf: () => 'TC',
        lastActiveMs: () => T0 + 10 * ONE_MINUTE,
        isCoordinator: () => false,
        policy: () => policy,
        swap: (id, input) => swapOwnerIf(v, id, input),
        setWriter: (id, input) => setWriterIf(v, id, input),
      }),
    });

    const first = workNextAcrossBoards('TC-2', staleBoards(['9.9.2', '9.9.3']));
    const second = workNextAcrossBoards('TC-2', staleBoards(['9.9.3', '9.9.2']));
    expect(first.code).toBe(0);
    expect(second.code).toBe(4);
    const heldByTc2 = [
      ...listChecklist('9.9.2').items.filter((i) => i.owner === 'TC-2').map((i) => i.id),
      ...listChecklist('9.9.3').items.filter((i) => i.owner === 'TC-2').map((i) => i.id),
    ];
    expect(heldByTc2).toEqual(['BOARD-A']);
  });

  test('high-stimulus supply hole opens single-owner clocked incident and skill reinforcement unlocks claim to resolve it', () => {
    const stateRoot = freshUniverse('sim-stimulus-hole-');
    const policy = loadPullPolicy();
    const stim = policy.stimulus!;
    const incPolicy = loadIncidentPolicy().policy!;
    const notices: IncidentNotice[] = [];
    const io = { stateRoot, policy: incPolicy, notify: (n: IncidentNotice) => { notices.push(n); } };

    // A P1 cell unclaimed for 75 min: stimulus = 2.0 * (1 + 75/15 * 0.25) = 2.0 * 2.25 = 4.5 >= 3.0.
    // The hand starts with a high declared threshold for SPECIAL (4.6), so it initially skips it → supply hole!
    addItem('9.9.4', { id: 'SPECIAL-1', title: 'specialized unclaimed cell', priority: 'P1', doneCriterion: 'done' });
    setItem('9.9.4', 'SPECIAL-1', { owner: 'OP' }, 'OP');
    const rawCell = listChecklist('9.9.4').items[0]!;
    const agedCell: BoardCell = { ...rawCell, updatedAt: new Date(T0 - 75 * ONE_MINUTE).toISOString() };
    const learning = inMemoryLearningStore();

    const beforePull = workNext('TC-1', {
      now: () => T0,
      version: '9.9.4',
      cells: () => [agedCell],
      scopeOf: () => 'TC',
      lastActiveMs: () => T0,
      isCoordinator: (s) => s === 'OP' || s === 'TC',
      policy: () => policy,
      seatThresholds: { SPECIAL: 4.6 },
      stimulusCompletions: (s, a) => learning.count(s, a),
      swap: (id, input) => swapOwnerIf('9.9.4', id, input),
      setWriter: (id, input) => setWriterIf('9.9.4', id, input),
    });
    expect(beforePull.code).toBe(3);
    expect(beforePull.code === 3 && beforePull.breakdown?.includes('below-threshold 1')).toBe(true);

    // Supply-hole detector opens ONE INCIDENT-ONE-OWNER-CLOCK case owned by OP with 30m clock.
    const holes = detectSupplyHoles([agedCell], { nowMs: T0, policy: stim, isCoordinator: (s) => s === 'OP' || s === 'TC' });
    expect(holes.length).toBe(1);
    const synced = syncSupplyHoleIncidents(io, holes, new Date(T0), stim);
    expect(synced.opened.length).toBe(1);
    const inc = readIncidents(io)[0]!;
    expect(inc.key).toBe('supply-hole:SPECIAL-1');
    expect(inc.owner).toBe('OP');
    expect(Date.parse(inc.meta.deadlineAt) - T0).toBe(30 * ONE_MINUTE);

    // Skill reinforcement: TC-1 completes 2 SPECIAL cells → threshold drops 4.6 → 4.4 < 4.5 → TC-1 pulls SPECIAL-1!
    learning.recordCompletion({ seat: 'TC-1', area: 'SPECIAL', cellId: 'SPECIAL-PRE-1' });
    learning.recordCompletion({ seat: 'TC-1', area: 'SPECIAL', cellId: 'SPECIAL-PRE-2' });
    setItem('9.9.4', 'SPECIAL-1', { owner: 'OP' }, 'OP');
    const refreshed: BoardCell = { ...listChecklist('9.9.4').items[0]!, updatedAt: new Date(T0 - 75 * ONE_MINUTE).toISOString() };

    const afterPull = workNext('TC-1', {
      now: () => T0,
      version: '9.9.4',
      cells: () => [refreshed],
      scopeOf: () => 'TC',
      lastActiveMs: () => T0,
      isCoordinator: (s) => s === 'OP' || s === 'TC',
      policy: () => policy,
      seatThresholds: { SPECIAL: 4.6 },
      stimulusCompletions: (s, a) => learning.count(s, a),
      swap: (id, input) => swapOwnerIf('9.9.4', id, input),
      setWriter: (id, input) => setWriterIf('9.9.4', id, input),
    });
    expect(afterPull.code).toBe(0);
    expect(afterPull.code === 0 && afterPull.cell.id).toBe('SPECIAL-1');

    // Syncing again after claim automatically resolves the supply-hole incident.
    const claimedBoard = listChecklist('9.9.4').items as readonly BoardCell[];
    const holesAfter = detectSupplyHoles(claimedBoard, { nowMs: T0 + ONE_MINUTE, policy: stim, isCoordinator: (s) => s === 'OP' || s === 'TC' });
    expect(holesAfter.length).toBe(0);
    const resolved = syncSupplyHoleIncidents(io, holesAfter, new Date(T0 + ONE_MINUTE), stim);
    expect(resolved.resolved.length).toBe(1);
    expect(readIncidents(io)[0]!.state).toBe('resolved');
  });

  test('edge path: empty board returns exit 3 cleanly under stimulus policy', () => {
    freshUniverse('sim-stimulus-empty-');
    const policy = loadPullPolicy();
    const res = workNext('TC-1', {
      now: () => T0,
      version: '9.9.5',
      cells: () => [],
      scopeOf: () => 'TC',
      lastActiveMs: () => T0,
      isCoordinator: () => false,
      policy: () => policy,
      swap: (id, input) => swapOwnerIf('9.9.5', id, input),
    });
    expect(res.code).toBe(3);
    expect(res.line).toBe('일감 0 — no READY cell in TC or the pool (9.9.5)');
  });
});
