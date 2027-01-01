// REBUILD-PR-66018-PROOF — C1 E1 rebuild PR 66018 door close on missing and same-tick replay
import { join } from 'node:path';
import type { PrCellBinding } from '../../../land-graph/cell-link.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import { type CellIn, type PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { simWorldScenarios as doorScenarios } from './judge-door-before-fresh.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const headHex = (n: number): string => n.toString(16).padStart(2, '0').repeat(20);
const declares = (id: string): PrCellBinding => ({
  declared: [id],
  title: [],
  branch: [],
  pipeline: [],
  selfDeclared: true,
  evidence: [],
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REBUILD-PR-66018-PROOF',
    title: 'C1 E1 rebuild PR 66018 door close on missing and same-tick replay',
    async run(ctx) {
      // E1: original behavior at boundaries (judge-door-before-fresh)
      const baseOutcome = await doorScenarios[0]!.run(ctx);
      if (!baseOutcome.ok) return baseOutcome;

      // C1a: when door.kind === 'missing' at the action door in runTick, closeDoor is called
      // so the door is blocked on tick 1 and freshFacts is skipped on tick 2.
      const t0 = Date.UTC(2026, 11, 31, 4, ctx.seed, 0);
      const holdMs = 3_600_000;
      const missingId = `SIM-MISSING-${ctx.seed}`;
      const prMissing = 66000 + ctx.seed * 10 + 1;
      const hMissing = headHex(ctx.seed * 3 + 1);

      const missingCell: CellIn = {
        id: missingId,
        title: 'missing at action door cell',
        status: 'yellow',
        owner: 'SIM-H',
        evidence: `#${prMissing} merged`,
        doneCriterion: 'bun test src/missing.test.ts passes',
        updatedAt: new Date(t0).toISOString(),
        updatedBy: 'SIM-H',
      };

      const staleReadyFacts = new Map<number, PrFacts>([
        [
          prMissing,
          {
            pr: prMissing,
            merged: true,
            landedHead: hMissing,
            files: ['src/missing.ts', 'src/missing.test.ts'],
            securityFindings: [],
            binding: declares(missingId),
            receipt: {
              head: hMissing,
              dir: `PREGATE-GREEN/${prMissing}-${hMissing.slice(0, 12)}-sim`,
              focusedFiles: 1,
              focused: { pass: 1, fail: 0 },
              grade: 'L2',
              focusedExit: 0,
            },
          },
        ],
      ]);

      const freshMissingFacts = new Map<number, PrFacts>([
        [
          prMissing,
          {
            pr: prMissing,
            merged: false,
            landedHead: null,
            receipt: null,
            files: ['src/missing.ts', 'src/missing.test.ts'],
            securityFindings: [],
            binding: declares(missingId),
          },
        ],
      ]);

      const missingFreshCalls: string[] = [];
      const missingMem = fileMemory(join(ctx.universeRoot, `rebuild-missing-s${ctx.seed}`));
      const missingPorts: ButlerPorts = {
        memory: missingMem,
        merged: new Set(),
        doorHoldMs: holdMs,
        sign: () => { throw new Error('should not sign missing cell'); },
        readCell: (id) => (id === missingId ? missingCell : null),
        freshFacts: (c) => {
          missingFreshCalls.push(c.id);
          return freshMissingFacts;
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

      const viewMissing = (nowMs: number): ButlerView => ({
        now: new Date(nowMs),
        version: '0.4.34',
        cells: [missingCell],
        prFacts: staleReadyFacts,
        holds: [],
        blocks: [],
        hands: [],
      });

      const r1 = await runTick(viewMissing(t0), missingPorts);
      missingFreshCalls.length = 0;
      const r2 = await runTick(viewMissing(t0 + 60_000), missingPorts);

      const missingObs = {
        tick1Blocked: r1.doorBlocked?.map((d) => d.cell) ?? [],
        tick1NotSigned: r1.notSigned.map((n) => n.cell),
        tick2Held: r2.doorHeld?.map((d) => d.cell) ?? [],
        tick2Refused: r2.signRefused.map((s) => s.cell),
        tick2FreshCalls: [...missingFreshCalls],
      };
      ctx.recorder.event('rebuild-pr-66018.missing-door', missingObs);

      const wantMissing = {
        tick1Blocked: [missingId],
        tick1NotSigned: [missingId],
        tick2Held: [missingId],
        tick2Refused: [missingId],
        tick2FreshCalls: [missingId],
      };
      if (JSON.stringify(missingObs) !== JSON.stringify(wantMissing)) {
        return simWorldFailure('rebuild-pr-66018-missing-door-mismatch', JSON.stringify({ missingObs, wantMissing }));
      }

      // C1b: same-tick replay of pre.doorHeld (at === now.toISOString()) records in notSigned
      // rather than signRefused when !opts.signOnly (while later tick r2 above retains signRefused).
      const rReplayNormal = await runTick(viewMissing(t0), missingPorts);

      const replayObs = {
        normalNotSigned: rReplayNormal.notSigned.map((n) => n.cell),
        normalRefused: rReplayNormal.signRefused.map((s) => s.cell),
        normalHeld: rReplayNormal.doorHeld?.map((d) => d.cell) ?? [],
      };
      ctx.recorder.event('rebuild-pr-66018.same-tick-replay', replayObs);

      const wantReplay = {
        normalNotSigned: [missingId],
        normalRefused: [],
        normalHeld: [missingId],
      };
      if (JSON.stringify(replayObs) !== JSON.stringify(wantReplay)) {
        return simWorldFailure('rebuild-pr-66018-replay-mismatch', JSON.stringify({ replayObs, wantReplay }));
      }

      return { ok: true };
    },
  },
];
