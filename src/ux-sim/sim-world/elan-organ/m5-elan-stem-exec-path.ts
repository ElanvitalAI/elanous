// M5-ELAN-STEM-EXEC-PATH — elan-stem execPath live execution
// Drives the real stemRepair + loadStemPolicy door in src/kit/elan-stem/index.ts against
// fake warm cells and a ledger file in ctx.universeRoot, verifying live execPath completion
// (without cold fallback) as well as exec-error isolation and recovery on another cell.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { loadStemPolicy, stemRepair, type StemCell } from '../../../kit/elan-stem/index.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.UTC(2026, 11, 22, 16, 0);
const cell = (id: string, hostClass = 'fleet', jobs = 0): StemCell => ({
  id,
  lineage: 'stem',
  host: `${hostClass}-${id}`,
  hostClass,
  jobs,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'M5-ELAN-STEM-EXEC-PATH',
    title: 'elan-stem execPath live execution',
    async run(ctx) {
      const root = join(ctx.universeRoot, `m5-exec-path-s${ctx.seed}-${ctx.engine}`);
      mkdirSync(root, { recursive: true });
      const ledgerPath = join(root, 'ledger.jsonl');
      const policy = loadStemPolicy();

      let nowMs = NOW + ctx.seed * 60_000;
      let coldCalls = 0;
      const execCalls: Array<{ cellId: string; pr: number }> = [];
      let failCellId: string | null = 'fl-a';
      let activeCells: StemCell[] = [cell('hq-1', 'hq'), cell('fl-a', 'fleet')];

      ctx.recorder.step('Run stemRepair with live execPath failing on fl-a then succeeding on fl-b');
      const repair = stemRepair(
        async (car) => {
          coldCalls++;
          return { outcome: 'merged', head: `cold-${car.head}` };
        },
        {
          body: 'stem',
          policy: () => policy,
          cells: () => activeCells,
          execPath: async (c, car) => {
            execCalls.push({ cellId: c.id, pr: car.pr });
            if (c.id === failCellId) {
              throw new Error('simulated 1-turn body stall (commit=0)');
            }
            return { outcome: 'merged', head: `live-${car.head}` };
          },
          ledger: (row) => appendFileSync(ledgerPath, `${JSON.stringify(row)}\n`),
          now: () => nowMs,
        },
      );

      // 1) First attempt on fl-a throws -> refused + elan.stem.exec-error (no cold fallback)
      const firstOut = await repair({ pr: 44901, head: 'h1' });
      // 2) Re-lease on fl-b -> live execPath completes successfully
      nowMs += 10_000;
      activeCells = [cell('hq-1', 'hq'), cell('fl-b', 'fleet')];
      const secondOut = await repair({ pr: 44902, head: 'h2' });

      const rows = readFileSync(ledgerPath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { event: string; cell?: string; decision?: string; outcome?: string });

      const actual = {
        firstOutcome: firstOut.outcome,
        secondOutcome: secondOut.outcome,
        secondHead: secondOut.head ?? null,
        coldCalls,
        execCalls,
        planDecisions: rows.filter((r) => r.event === 'elan.stem.plan').map((r) => r.decision ?? null),
        executedCells: rows.filter((r) => r.event === 'elan.stem.executed').map((r) => r.cell ?? null),
        execErrorCells: rows.filter((r) => r.event === 'elan.stem.exec-error').map((r) => r.cell ?? null),
        coldFallbacks: rows.filter((r) => r.event === 'elan.stem.cold-fallback').length,
      };

      const expected = {
        firstOutcome: 'refused',
        secondOutcome: 'merged',
        secondHead: 'live-h2',
        coldCalls: 0,
        execCalls: [
          { cellId: 'fl-a', pr: 44901 },
          { cellId: 'fl-b', pr: 44902 },
        ],
        planDecisions: ['differentiate', 'differentiate'],
        executedCells: ['fl-b'],
        execErrorCells: ['fl-a'],
        coldFallbacks: 0,
      };

      ctx.recorder.event('elan-organ.m5-elan-stem-exec-path', actual);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: 2,
        completed: 1,
        hints: 0,
        tasks: 2,
        timeMs: 10,
      });

      if (!isDeepStrictEqual(actual, expected)) {
        return {
          ok: false,
          reason: 'elan-stem live execPath mismatch',
          diff: JSON.stringify({ expected, actual }),
        };
      }
      return {
        ok: true,
        reason: 'stemRepair live execPath completed on warm fleet cell without cold fallback',
      };
    },
  },
];
