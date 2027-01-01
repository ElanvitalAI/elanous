// GOAL-LAND-REPAIR-56663-PROOF — proves #56663 (SUPPLY-KPI-PICKABLE-PER-IDLE unread supply on corrupt ledger) and main's supply-kpi-pickable-per-idle both work together.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy,
  nodeRead,
  readLedger,
  releaseLock,
  type ConductorDeps,
  type ConductorPorts,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { liveSupplyPickable } from '../../../kit/supply-pickable/live.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as supplyScenes } from './supply-kpi-pickable-per-idle.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-56663-PROOF',
    title: 'LAND-REPAIR-56663-CLASH-1227: main supply KPI and #56663 corrupt-ledger unread-supply handling both hold',
    async run(ctx) {
      const original = await supplyScenes[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'original') });
      if (!original.ok) return original;

      const root = join(ctx.universeRoot, 'corrupt-56663');
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const now = new Date('2026-12-26T00:00:00.000Z');
      const ports = {
        boards: () => ['0.4.28'],
        throughput: () => ({ lands: 10, target: 30 }),
        boardList: () => [{ id: 'CELL-1', title: 'CELL-1', status: 'yellow', priority: 'P0', doneCriterion: 'works', contract: simCellContract('CELL-1') }],
        boardSet: () => true,
        brain: async () => null,
        hosts: () => ['h1'],
        preemptible: () => true,
        accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => ({ ok: true, detail: 'ok' }),
        readBatch: () => null,
        pregateStart: () => ({ ok: true, detail: 'sim' }),
        pregatePoll: () => null,
        prView: () => null,
        prReady: () => false,
        mail: () => false,
      } as unknown as ConductorPorts;
      const deps = { dir, now, runId: 'goal-land-repair-56663-proof', policy: loadFleetConductorPolicy(), ports } as ConductorDeps;
      const ledgerFile = join(dir, 'ledger.json');
      const results: Array<{
        outcome: string;
        why: string;
        ledgerPreserved: boolean;
        readLedgerRejected: boolean;
        candidatesEmpty: boolean;
        supplyRead: boolean;
        supplyUnread: string | null | undefined;
        supplyPickable: number | null | undefined;
        livePickablePerIdle: number | null;
        liveWhy: string | null;
      }> = [];

      try {
        for (const broken of ['{"goals": {"TORN-A": ', '{"goals":', 'null', '[]']) {
          writeFileSync(ledgerFile, broken);
          writeFileSync(
            join(dir, 'candidates.json'),
            JSON.stringify({
              at: now.toISOString(),
              capacity: { room: 1 },
              candidates: [{ id: 'STALE' }],
              supply: { at: now.toISOString(), read: true, pickable: 10 },
            }),
          );
          const out = await nodeRead(deps);
          const saved = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8'));
          const reading = liveSupplyPickable(root, +now, { floor: 1, freshMin: 60 });
          let readLedgerRejected = false;
          try { readLedger(deps); } catch { readLedgerRejected = true; }
          results.push({
            outcome: out.outcome,
            why: 'why' in out ? String(out.why) : '',
            ledgerPreserved: readFileSync(ledgerFile, 'utf8') === broken,
            readLedgerRejected,
            candidatesEmpty: Array.isArray(saved.candidates) && saved.candidates.length === 0,
            supplyRead: saved.supply?.read,
            supplyUnread: saved.supply?.unread,
            supplyPickable: saved.supply?.pickable,
            livePickablePerIdle: reading.pickablePerIdle,
            liveWhy: reading.why ?? null,
          });
        }
      } finally {
        releaseLock(deps);
      }

      const expectedRow = {
        outcome: 'error',
        why: 'ledger-unreadable',
        ledgerPreserved: true,
        readLedgerRejected: true,
        candidatesEmpty: true,
        supplyRead: false,
        supplyUnread: 'ledger-unreadable',
        supplyPickable: null,
        livePickablePerIdle: null,
        liveWhy: 'fleet conductor ledger unreadable',
      };
      const expected = [expectedRow, expectedRow, expectedRow, expectedRow];

      ctx.recorder.event('goal-land-repair-56663.proof', { originalOk: original.ok, cases: results.length });
      if (JSON.stringify(results) !== JSON.stringify(expected)) {
        return simWorldFailure('goal-land-repair-56663-mismatch', JSON.stringify({ results, expected }));
      }
      return { ok: true };
    },
  },
];
