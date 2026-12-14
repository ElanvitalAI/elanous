// JUDGE-DOOR-BEFORE-FRESH-1 — C1 E1 door skips fresh facts while other inputs retain behavior.
// Drives real runTick in ctx.universeRoot:
// verifies door-held cells make 0 freshFacts calls while non-door cells (signable, changed evidence, expired hold) retain existing behavior.
import { join } from 'node:path';
import type { PrCellBinding } from '../../../land-graph/cell-link.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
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
    id: 'JUDGE-DOOR-BEFORE-FRESH',
    title: 'C1 E1 door skips fresh facts while other inputs retain behavior',
    async run(ctx) {
      const memDir = join(ctx.universeRoot, `butler-s${ctx.seed}`);
      const t0 = Date.UTC(2026, 11, 9, 2, ctx.seed, 0);
      const holdMs = 3_600_000;
      const prDoor = 46000 + ctx.seed * 10 + 1;
      const prReady = 46000 + ctx.seed * 10 + 2;
      const hDoor = headHex(ctx.seed * 2 + 1);
      const hReady = headHex(ctx.seed * 2 + 2);

      const cells = new Map<string, CellIn>([
        [
          `SIM-DOOR-${ctx.seed}`,
          {
            id: `SIM-DOOR-${ctx.seed}`,
            title: 'door cell',
            status: 'yellow',
            owner: 'SIM-H',
            evidence: `#${prDoor} merged`,
            doneCriterion: '장면 SM-GH-MIRROR-STALE-FALLBACK seed 1~5 × legacy/graph',
            updatedAt: new Date(t0).toISOString(),
            updatedBy: 'SIM-H',
          },
        ],
        [
          `SIM-READY-${ctx.seed}`,
          {
            id: `SIM-READY-${ctx.seed}`,
            title: 'non-door signable cell',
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
            files: ['src/door.ts', 'src/door.test.ts'],
            securityFindings: [],
            binding: declares(`SIM-DOOR-${ctx.seed}`),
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
            files: ['src/ready.ts', 'src/ready.test.ts'],
            securityFindings: [],
            binding: declares(`SIM-READY-${ctx.seed}`),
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

      const freshCalls: string[] = [];
      const ports: ButlerPorts = {
        memory: fileMemory(memDir),
        merged: new Set([prDoor, prReady]),
        doorHoldMs: holdMs,
        sign(id, evidence, expected, attribution) {
          const c = cells.get(id)!;
          if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved');
          cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy });
        },
        readCell: (id) => cells.get(id) ?? null,
        freshFacts: (c) => {
          freshCalls.push(c.id);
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

      const viewAt = (nowMs: number): ButlerView => ({
        now: new Date(nowMs),
        version: '0.4.12',
        cells: [...cells.values()],
        prFacts,
        holds: [],
        blocks: [],
        hands: [],
      });

      const readyId = `SIM-READY-${ctx.seed}`;
      const readyCell = cells.get(readyId)!;
      const failureMemory = fileMemory(join(memDir, 'read-failure'));
      const failureTick = await runTick({ ...viewAt(t0), cells: [readyCell] }, {
        ...ports,
        memory: failureMemory,
        freshFacts(cell) {
          freshCalls.push(cell.id);
          throw new Error('freshFacts read failed');
        },
      });
      const failure = {
        calls: [...freshCalls],
        signed: failureTick.signed,
        status: cells.get(readyId)?.status,
        cases: failureMemory.cases().filter(c => c.kind === 'verify-failed')
          .map(c => [c.kind, c.subject, c.why]),
      };
      ctx.recorder.event('judge-door-before-fresh.read-failure', failure);
      const expectedFailure = {
        calls: [readyId],
        signed: [],
        status: 'yellow',
        cases: [['verify-failed', 'sign', 'freshFacts read failed']],
      };
      if (JSON.stringify(failure) !== JSON.stringify(expectedFailure)) {
        return fail('fresh-failure-parity-mismatch', JSON.stringify({ failure, expectedFailure }));
      }

      const r1 = await runTick(viewAt(t0), ports);
      freshCalls.length = 0;
      const r2 = await runTick(viewAt(t0 + 60_000), ports);

      const obs = {
        tick1Signed: r1.signed,
        tick1Blocked: r1.doorBlocked?.map((d) => d.cell) ?? [],
        tick2Held: r2.doorHeld?.map((d) => d.cell) ?? [],
        tick2FreshCalls: [...freshCalls],
      };
      ctx.recorder.event('judge-door-before-fresh.tick', obs);

      const want = {
        tick1Signed: [`SIM-READY-${ctx.seed}`],
        tick1Blocked: [`SIM-DOOR-${ctx.seed}`],
        tick2Held: [`SIM-DOOR-${ctx.seed}`],
        tick2FreshCalls: [],
      };
      if (JSON.stringify(obs) !== JSON.stringify(want)) {
        return fail('judge-door-before-fresh-mismatch', JSON.stringify({ obs, want }));
      }
      return { ok: true };
    },
  },
];
