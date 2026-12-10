// HEMATOPOIESIS-FLEET (ELAN-HSC-POOL-5) — The live stem pool simulation refuses HQ placement
// while leasing eligible fleet/spot cells through the existing unified fleet pool (`createFleetPool`).
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { createLiveStemPool } from '../../../kit/elan-stem/live.js';
import type { StemCell } from '../../../kit/elan-stem/index.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const cell = (id: string, hostClass = 'fleet', lineage = 'stem', jobs = 0): StemCell => ({
  id,
  lineage,
  host: `${hostClass}-${id}`,
  hostClass,
  jobs,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEMATOPOIESIS-FLEET',
    title: 'Fleet leases cells without HQ placement',
    async run(ctx) {
      const root = join(ctx.universeRoot, `hematopoiesis-fleet-s${ctx.seed}-${ctx.engine}`);
      mkdirSync(root, { recursive: true });
      const ledgerPath = join(root, 'ledger.jsonl');
      let nowMs = Date.UTC(2026, 11, 10, 0, 0) + ctx.seed * 60_000;

      // 1) Mixed pool (1 HQ cell + 2 fleet cells): HQ is refused outright; 2 jobs lease through createFleetPool on fleet hosts only.
      const ranHosts: string[] = [];
      let liveCells: StemCell[] = [
        cell('hq-1', 'hq'),
        cell('fl-1', 'fleet'),
        cell('fl-2', 'spot'),
      ];
      const adapter = createLiveStemPool({
        captain: `hsc-fleet-s${ctx.seed}`,
        universe: 'prod',
        getCells: () => liveCells,
        now: () => nowMs,
        onLedger: (row) => appendFileSync(ledgerPath, `${JSON.stringify(row)}\n`),
        runCell: async (c, env) => {
          ranHosts.push(c.host);
          return { ok: true, output: `leased:${c.id}:${env.prompt}` };
        },
        resetStep: async () => {},
      });

      const res1 = await adapter.leaseCells({
        signals: { needs_merge: 2 },
        jobs: [
          { recipe: 'smart-merge', input: '44901' },
          { recipe: 'smart-merge', input: '44902' },
        ],
      });

      // 2) HQ-only placement attempt: placeClass='hq' + only HQ cell -> 0 spawns, 0 fleet leases, HQ refused.
      nowMs += 60_000;
      const hqOnlyHosts: string[] = [];
      const hqOnlyCells: StemCell[] = [cell('hq-only', 'hq')];
      const hqAdapter = createLiveStemPool({
        captain: `hsc-hq-only-s${ctx.seed}`,
        universe: 'prod',
        getCells: () => hqOnlyCells,
        now: () => nowMs,
        onLedger: (row) => appendFileSync(ledgerPath, `${JSON.stringify(row)}\n`),
        runCell: async (c, env) => {
          hqOnlyHosts.push(c.host);
          return { ok: true, output: `unexpected:${c.id}:${env.prompt}` };
        },
      });
      const res2 = await hqAdapter.leaseCells({
        signals: { needs_merge: 1 },
        jobs: [{ recipe: 'smart-merge', input: '44903' }],
        placeClass: 'hq',
      });

      const ledgerRows = readFileSync(ledgerPath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { event: string });

      const actual = {
        mixedRefusedHqIds: res1.refusedHq.map((r) => r.cellId),
        mixedRanHosts: [...ranHosts].sort(),
        mixedDelivered: res1.snapshot.delivered,
        mixedNotificationsOk: res1.notifications.every((n) => n.ok),
        mixedResets: res1.resets.map((r) => r.outcome),
        hqOnlySpawned: res2.plan.spawn.length,
        hqOnlyRefusedIds: res2.refusedHq.map((r) => r.cellId),
        hqOnlyRanCount: hqOnlyHosts.length,
        hqOnlyWaiting: res2.plan.waiting.length,
        hqRefusedLedgerCount: ledgerRows.filter((r) => r.event === 'elan.stem.hq-refused').length,
      };
      const expected = {
        mixedRefusedHqIds: ['hq-1'],
        mixedRanHosts: ['fleet-fl-1', 'spot-fl-2'],
        mixedDelivered: 2,
        mixedNotificationsOk: true,
        mixedResets: ['reused', 'reused'],
        hqOnlySpawned: 0,
        hqOnlyRefusedIds: ['hq-only'],
        hqOnlyRanCount: 0,
        hqOnlyWaiting: 1,
        hqRefusedLedgerCount: 2,
      };

      ctx.recorder.event('land.hematopoiesis-fleet', actual);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: 2,
        completed: 2,
        hints: 0,
        tasks: 2,
        timeMs: 10,
      });

      if (!isDeepStrictEqual(actual, expected)) {
        return {
          ok: false,
          reason: 'hematopoiesis-fleet placement or lease mismatch',
          diff: JSON.stringify({ expected, actual }),
        };
      }
      return {
        ok: true,
        reason: 'live simulation refused HQ placement and leased fleet/spot cells through the existing fleet pool',
      };
    },
  },
];
