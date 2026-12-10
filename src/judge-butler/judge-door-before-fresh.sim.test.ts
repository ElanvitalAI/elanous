import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrCellBinding } from '../land-graph/cell-link.js';
import { runTick, type ButlerPorts, type ButlerView } from './body.js';
import type { CellIn, PrFacts } from './done-when.js';
import { checkDoorBeforeFresh, resolveFactsWithDoorPrecheck } from '../kit/judge-door/index.js';
import { fileMemory } from './memory.js';

const tempDirs: string[] = [];

function makeTempButlerRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'judge-door-before-fresh-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const headHex = (n: number): string => n.toString(16).padStart(2, '0').repeat(20);
const declares = (id: string): PrCellBinding => ({
  declared: [id],
  title: [],
  branch: [],
  pipeline: [],
  selfDeclared: true,
  evidence: [],
});

describe('JUDGE-DOOR-BEFORE-FRESH-1: door pre-check & non-target behavior parity', () => {
  test('pure resolver skips freshFacts (0 calls) for held door cell while invoking freshFacts on expired/changed/non-held inputs', () => {
    const t0 = Date.parse('2026-12-09T00:00:00.000Z');
    const holdMs = 3_600_000;
    const h = headHex(1);
    const pr = 45001;
    const cell: CellIn = {
      id: 'CELL-DOOR-1',
      title: 'door cell',
      status: 'yellow',
      owner: 'SIM-H',
      evidence: `#${pr} merged`,
      doneCriterion: '장면 supervisors/SIM-DOOR seed 1~3',
      updatedAt: new Date(t0).toISOString(),
      updatedBy: 'SIM-H',
    };
    const prFacts = new Map<number, PrFacts>([
      [
        pr,
        {
          pr,
          merged: true,
          landedHead: h,
          files: ['src/a.ts', 'src/a.test.ts'],
          securityFindings: [],
          binding: declares(cell.id),
          receipt: {
            head: h,
            dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-sim`,
            focusedFiles: 1,
            focused: { pass: 1, fail: 0 },
            grade: 'L2',
            focusedExit: 0,
          },
        },
      ],
    ]);

    // First encounter (no door block yet): calls fetchFresh once.
    let freshCalls = 0;
    const initial = resolveFactsWithDoorPrecheck(
      { cell, viewPrFacts: prFacts, held: undefined, build: 'b1', nowMs: t0, doorHoldMs: holdMs },
      () => {
        freshCalls += 1;
        return prFacts;
      },
    );
    expect(freshCalls).toBe(1);
    expect(initial.freshCalled).toBe(true);
    expect(initial.doorHeld).toBeNull();
    expect(initial.doorFp).not.toBeNull();

    const activeBlock = {
      reason: 'no-receipt' as const,
      fp: initial.doorFp!,
      at: new Date(t0).toISOString(),
      why: '시뮬 영수 미충족',
    };

    // Second encounter inside holdMs with identical inputs: 0 freshFacts calls!
    const pre = checkDoorBeforeFresh({
      cell,
      viewPrFacts: prFacts,
      held: activeBlock,
      build: 'b1',
      nowMs: t0 + 300_000,
      doorHoldMs: holdMs,
    });
    expect(pre.skippedFresh).toBe(true);

    const heldOut = resolveFactsWithDoorPrecheck(
      { cell, viewPrFacts: prFacts, held: activeBlock, build: 'b1', nowMs: t0 + 300_000, doorHoldMs: holdMs },
      () => {
        freshCalls += 1;
        return prFacts;
      },
    );
    expect(freshCalls).toBe(1);
    expect(heldOut.freshCalled).toBe(false);
    expect(heldOut.doorHeld).toEqual(activeBlock);

    // Non-target 1: green cell never calls freshFacts and leaves behavior unchanged.
    const nonYellow = resolveFactsWithDoorPrecheck(
      {
        cell: { ...cell, status: 'green' },
        viewPrFacts: prFacts,
        held: activeBlock,
        build: 'b1',
        nowMs: t0 + 300_000,
        doorHoldMs: holdMs,
      },
      () => {
        freshCalls += 1;
        return prFacts;
      },
    );
    expect(freshCalls).toBe(1);
    expect(nonYellow.doorHeld).toBeNull();

    // Non-target 2: changed evidence opens the door and calls freshFacts identically.
    const changedOut = resolveFactsWithDoorPrecheck(
      {
        cell: { ...cell, evidence: `#${pr} merged\nreceipt attached` },
        viewPrFacts: prFacts,
        held: activeBlock,
        build: 'b1',
        nowMs: t0 + 300_000,
        doorHoldMs: holdMs,
      },
      () => {
        freshCalls += 1;
        return prFacts;
      },
    );
    expect(freshCalls).toBe(2);
    expect(changedOut.freshCalled).toBe(true);
    expect(changedOut.doorHeld).toBeNull();

    // Non-target 3: expired door hold re-evaluates freshFacts identically.
    const expiredOut = resolveFactsWithDoorPrecheck(
      {
        cell,
        viewPrFacts: prFacts,
        held: activeBlock,
        build: 'b1',
        nowMs: t0 + holdMs + 1,
        doorHoldMs: holdMs,
      },
      () => {
        freshCalls += 1;
        return prFacts;
      },
    );
    expect(freshCalls).toBe(3);
    expect(expiredOut.freshCalled).toBe(true);
    expect(expiredOut.doorHeld).toBeNull();
  });

  test('runTick skips freshFacts (0 calls) for door-held cell while non-door signable cell signs as before', async () => {
    const root = makeTempButlerRoot();
    const t0 = Date.parse('2026-12-09T01:00:00.000Z');
    const holdMs = 3_600_000;
    const hDoor = headHex(2);
    const hReady = headHex(3);
    const prDoor = 45002;
    const prReady = 45003;

    const cells = new Map<string, CellIn>([
      [
        'DOOR-HELD-1',
        {
          id: 'DOOR-HELD-1',
          title: 'door held cell',
          status: 'yellow',
          owner: 'SIM-H',
          evidence: `#${prDoor} merged`,
          doneCriterion: '장면 SM-GH-MIRROR-STALE-FALLBACK seed 1~5 × legacy/graph',
          updatedAt: new Date(t0).toISOString(),
          updatedBy: 'SIM-H',
        },
      ],
      [
        'READY-CELL-1',
        {
          id: 'READY-CELL-1',
          title: 'signable non-door cell',
          status: 'yellow',
          owner: 'SIM-H',
          evidence: `#${prReady} merged\nsim PASS`,
          doneCriterion: 'bun test src/ready.test.ts passes',
          updatedAt: new Date(t0).toISOString(),
          updatedBy: 'SIM-H',
        },
      ],
    ]);

    const prFacts = new Map<number, PrFacts>([
      [
        prDoor,
        {
          pr: prDoor,
          merged: true,
          landedHead: hDoor,
          files: ['src/d.ts', 'src/d.test.ts'],
          securityFindings: [],
          binding: declares('DOOR-HELD-1'),
          receipt: {
            head: hDoor,
            dir: `PREGATE-GREEN/${prDoor}-${hDoor.slice(0, 12)}-sim`,
            focusedFiles: 1,
            focused: { pass: 1, fail: 0 },
            grade: 'L2',
            focusedExit: 0,
          },
        },
      ],
      [
        prReady,
        {
          pr: prReady,
          merged: true,
          landedHead: hReady,
          files: ['src/r.ts', 'src/r.test.ts'],
          securityFindings: [],
          binding: declares('READY-CELL-1'),
          receipt: {
            head: hReady,
            dir: `PREGATE-GREEN/${prReady}-${hReady.slice(0, 12)}-sim`,
            focusedFiles: 1,
            focused: { pass: 2, fail: 0 },
            grade: 'L2',
            focusedExit: 0,
          },
        },
      ],
    ]);

    const freshCallCells: string[] = [];
    const memory = fileMemory(root);
    const ports: ButlerPorts = {
      memory,
      merged: new Set([prDoor, prReady]),
      doorHoldMs: holdMs,
      sign(id, evidence, expected, attribution) {
        const c = cells.get(id)!;
        if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved');
        cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy });
      },
      readCell: (id) => cells.get(id) ?? null,
      freshFacts: (c) => {
        freshCallCells.push(c.id);
        return new Map([...prFacts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`)));
      },
      decomposeCriterion: async (_id, text) => ({
        trusted: true,
        requirements: [{ id: 'R1', text, classification: 'must' }],
      }),
      judgeCriterion: async (input) => ({
        trusted: true,
        policyVersion: 'sim',
        requirements: input.requirements.map((q) => ({
          id: q.id,
          classification: 'must' as const,
          fulfilled: true,
          evidenceIds: [input.evidence[0]!.id],
          reason: 'ok',
        })),
      }),
      expireHolds: () => [],
      post: () => null,
      answerHand: () => null,
      escalateHand: () => null,
      simSummaries: () => [],
    };

    const view = (nowMs: number): ButlerView => ({
      now: new Date(nowMs),
      version: '0.4.12',
      cells: [...cells.values()],
      prFacts,
      holds: [],
      blocks: [],
      hands: [],
    });

    // Tick 1: DOOR-HELD-1 is refused & enters door; READY-CELL-1 signs cleanly.
    const r1 = await runTick(view(t0), ports);
    expect(r1.signed).toEqual(['READY-CELL-1']);
    expect(r1.doorBlocked?.map((d) => d.cell)).toEqual(['DOOR-HELD-1']);

    // Tick 2: Reset call counter; DOOR-HELD-1 is held at the door -> freshFacts calls === 0!
    freshCallCells.length = 0;
    const r2 = await runTick(view(t0 + 60_000), ports);
    expect(r2.doorHeld?.map((d) => d.cell)).toEqual(['DOOR-HELD-1']);
    expect(freshCallCells).toEqual([]);
  });
});
