import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { simSceneIndex } from '../kit/requirement-judge/sim-evidence.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrCellBinding } from '../land-graph/cell-link.js';
import { runTick, type ButlerPorts, type ButlerView } from './body.js';
import type { CellIn, PrFacts } from './done-when.js';
import { checkDoorBeforeFresh, doorFingerprint, doorHolds, resolveFactsWithDoorPrecheck } from '../kit/judge-door/index.js';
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
  // Loading the real, repository-wide scene registry is a one-time fixture cost, not the tick under test.
  beforeAll(() => { simSceneIndex(); }, 60_000);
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
      { cell, viewPrFacts: prFacts, held: undefined, rules: 'r1', nowMs: t0, doorHoldMs: holdMs },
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
      rules: 'r1',
      nowMs: t0 + 300_000,
      doorHoldMs: holdMs,
    });
    expect(pre.skippedFresh).toBe(true);

    const heldOut = resolveFactsWithDoorPrecheck(
      { cell, viewPrFacts: prFacts, held: activeBlock, rules: 'r1', nowMs: t0 + 300_000, doorHoldMs: holdMs },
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
        rules: 'r1',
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
        rules: 'r1',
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
        rules: 'r1',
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

  test('non-target results and injected freshFacts failure match the old fetch-first algorithm', () => {
    const nowMs = Date.parse('2026-12-09T00:00:00Z');
    const cell: CellIn = { id: 'PARITY', title: 'parity', status: 'yellow', evidence: '#42 merged' };
    const viewPrFacts = new Map([[42, { value: 'view' }]]);
    const fresh = new Map([[42, { value: 'fresh' }]]);
    const input = { cell, viewPrFacts, held: undefined, rules: 'r1', nowMs, doorHoldMs: 60_000 };
    // Independent baseline: the original order fetched first, then computed the door fingerprint.
    const old = (fetch: () => typeof fresh) => {
      const facts = fetch();
      const doorFp = doorFingerprint({ ...cell, facts: facts.entries(), rules: input.rules });
      return { facts, doorFp, doorHeld: doorHolds(input.held, doorFp, nowMs, input.doorHoldMs) ? input.held : null, freshCalled: true };
    };
    let oldCalls = 0;
    let newCalls = 0;
    expect(resolveFactsWithDoorPrecheck(input, () => { newCalls++; return fresh; }))
      .toEqual(old(() => { oldCalls++; return fresh; }));
    expect([oldCalls, newCalls]).toEqual([1, 1]);

    const failure = new Error('injected freshFacts failure');
    const capture = (fn: () => unknown) => { try { fn(); return null; } catch (error) { return error; } };
    const oldFailure = capture(() => old(() => { oldCalls++; throw failure; }));
    const newFailure = capture(() => resolveFactsWithDoorPrecheck(input, () => { newCalls++; throw failure; }));
    expect(oldFailure).toBe(failure);
    expect(newFailure).toBe(oldFailure);
    expect([oldCalls, newCalls]).toEqual([2, 2]);
  });

  test('runTick skips freshFacts (0 calls) for door-held cell while non-door signable cell signs as before', async () => {
    expect(simSceneIndex().get('JUDGE-EVIDENCE-ACCEPT-SIM-RUN')).toBe('supervisors');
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
          doneCriterion: 'Run the JUDGE-EVIDENCE-ACCEPT-SIM-RUN simulation with seeds 1–5 on legacy and graph.',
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
      // #51530 requires a head source reader; this fixture models the cited head containing the real scene.
      simSourceAt: (head, path, pr) => head === hDoor && pr === prDoor && path === 'src/ux-sim/sim-world/supervisors/judge-evidence-accept-sim-run.ts'
        ? readFileSync(new URL('../ux-sim/sim-world/supervisors/judge-evidence-accept-sim-run.ts', import.meta.url), 'utf8') : null,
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

    // An unheld signable cell must preserve the old action-level failure and audit result.
    const failMemory = fileMemory(makeTempButlerRoot());
    const calls: string[] = [];
    const failingPorts: ButlerPorts = { ...ports, memory: failMemory, freshFacts: c => { calls.push(c.id); throw new Error('injected freshFacts failure'); } };
    const failView: ButlerView = { ...view(t0), cells: [cells.get('READY-CELL-1')!] };
    const failed = await runTick(failView, failingPorts);
    const failedCases = failMemory.cases().filter(c => c.kind === 'verify-failed');
    expect(calls).toEqual(['READY-CELL-1']);
    expect(failedCases.map(c => [c.kind, c.subject, c.why])).toEqual([['verify-failed', 'READY-CELL-1', 'injected freshFacts failure']]);
    // Phase timings were added after the pre-door baseline (#46312). Verify their
    // contract independently; wall-clock durations, like usedSec, are nondeterministic.
    const { usedSec: _elapsed, phases, ...budget } = failed.budget!;
    expect(Object.keys(phases ?? {}).sort()).toEqual(['actions', 'plan', 'queue.plan', 'queue.wake', 'report', 'scale.queue', 'state.persist']); // JUDGE-ROUND-ENDS-ITSELF names the steps after signing
    for (const seconds of Object.values(phases ?? {})) {
      expect(Number.isFinite(seconds)).toBe(true);
      expect(seconds).toBeGreaterThanOrEqual(0);
    }
    // All non-timing fields remain compared. Since #58659 a failed fact read stands at its cell, is tried again next tick, and the queue says it.
    expect({ ...failed, budget }).toEqual({
  "bookkeeping": [],
  "partial": true,
  "shards": { demand: 1, k: 1, perShard: expect.any(Number), kMax: expect.any(Number),
    workers: [{ index: 0, claimed: 1, busy: 0, lost: 0, signed: 0 }] },
  "level": "live",
  "at": "2026-12-09T01:00:00.000Z",
  "signed": [],
  "signRefused": [],
  "notSigned": [{ "cell": "READY-CELL-1", "why": "injected freshFacts failure" }],
  "expired": [],
  "proposed": [],
  "escalated": [],
  "answered": [],
  "freed": [],
  "frozenHands": 0,
  "planned": 2,
  "digest": null,
  "e4": {
    "tried": 0,
    "ok": 0,
    "fail": 0,
    "waiting": 0,
    "noCommand": 0,
    "cooldown": 0,
    "cap": 0
  },
  "doorBlocked": [],
  "doorHeld": [],
  "gone": [],
  "queue": [
    {
      "cell": "READY-CELL-1",
      "lane": "butler",
      "reason": "signable",
      "why": "injected freshFacts failure",
      "since": "2026-12-09T01:00:00.000Z"
    }
  ],
  "scaleQueue": [
    {
      "cell": "READY-CELL-1",
      "lane": "butler",
      "reason": "signable",
      "why": "injected freshFacts failure",
      "since": "2026-12-09T01:00:00.000Z",
      "pr": 45003,
      "head": "0303030303030303030303030303030303030303"
    }
  ],
  "queueKpi": {
    "size": 1,
    "butler": 1,
    "jud": 0,
    "evidence": 0,
    "judgeQueueMedianWaitMin": 0,
    "humanWaitMaxMin": 0,
    "woken": 0,
    "started": 0
  },
  "capsuleEvidence": {
    "candidates": 0,
    "withCommand": 0,
    "landed": 0,
    "blocked": 0
  },
  "deviceTopics": [],
  "factsMissDeferred": 0,
  "fleetGoals": [],
  "liveProof": [],
  "stageDecision": {
    "at": "2026-12-09T01:00:00.000Z",
    "owner": "REVIEW-LOOP",
    "k": 1,
    "bodyLimit": 0,
    "bodyShare": 0,
    "previousFixedRequest": 0,
    "conversion": {
      "action": "request",
      "desired": 1,
      "to": "GUARDIAN"
    },
    "inputs": {
      "waitingCells": 1,
      "evidenceBacklog": 0,
      "availableBodies": 0,
      "busyBodies": 0,
      "cacheHitRatio": null,
      "costLastHour": null
    }
  },
  "woke": [],
  "budget": {
    "limitSec": 240,
    "deferredRuns": 0,
    "deferredSigns": 1
  }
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
