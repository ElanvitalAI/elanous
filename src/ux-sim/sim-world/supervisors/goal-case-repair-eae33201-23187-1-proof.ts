import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { enqueueUndoMeasurement } from '../../../kit/undo-records/measurement-goal.js';
import { goalHeading } from '../../../worker/goal-heading.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-EAE33201-23187-1-PROOF',
    title: 'Newly enqueued and legacy undo-measurement goals ship with valid headings while arbitrary headingless goals are refused',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'state');
      const ledgerDir = join(stateRoot, 'loop-agents', 'fleet-conductor');
      mkdirSync(ledgerDir, { recursive: true });
      const policy = loadFleetConductorPolicy();
      const now = new Date('2026-12-23T12:00:00Z');

      // W1: enqueueUndoMeasurement produces a meaningful level-one heading, retains task content, and deduplicates.
      const firstEnqueue = enqueueUndoMeasurement(stateRoot, { cell: 'CASE-REPAIR-EAE33201-23187-1', rows: ['C1', 'E1'] });
      const secondEnqueue = enqueueUndoMeasurement(stateRoot, { cell: 'CASE-REPAIR-EAE33201-23187-1', rows: ['C1', 'E1', 'U1'] });
      if (!firstEnqueue || !secondEnqueue) {
        return simWorldFailure('W1: enqueueUndoMeasurement returned false', 'enqueue failed');
      }
      const enqueuedLedger = readLedger({ dir: ledgerDir });
      const enqueuedRows = Object.values(enqueuedLedger.goals);
      if (enqueuedRows.length !== 1) {
        return simWorldFailure(`W1: expected 1 deduplicated goal row, got ${enqueuedRows.length}`, 'dedup failed');
      }
      const generatedGoal = enqueuedRows[0]!;
      const generatedHeading = goalHeading(generatedGoal.goal);
      if (generatedHeading !== 'Measure missing undo records for CASE-REPAIR-EAE33201-23187-1') {
        return simWorldFailure(`W1: unexpected goalHeading=${String(generatedHeading)}`, 'missing heading');
      }
      if (!generatedGoal.goal?.includes('Measure the missing undo records for board cell CASE-REPAIR-EAE33201-23187-1, rows C1, E1.')) {
        return simWorldFailure('W1: generated goal lost its measurement task content', 'missing task');
      }

      // C1, W2, W3, W4: ship newly generated, legacy headingless, authored-heading, and arbitrary headingless goals.
      const shipDir = join(ctx.universeRoot, 'ship-ledger');
      mkdirSync(shipDir, { recursive: true });
      const sent: string[] = [];
      const ports = {
        shipToHq: ({ title }: { title: string }) => {
          sent.push(title);
          return { ok: true, pr: 100 + sent.length, head: 'a'.repeat(40) };
        },
      } as unknown as ConductorPorts;
      const d = { dir: shipDir, now, policy, ports, runId: 'undo-proof' };
      const base = {
        version: '0.5.2', priority: 'P0', kind: 'implement' as const, world: 'ops',
        done: 'Sealed undo records answer the judge', route: 'goal' as const, why: '',
        status: 'ship' as const, at: now.toISOString(), triedHosts: [] as string[], summary: 'finished',
        ship: { host: 'worker', branch: 'capsule/b37b3704-8ce', tries: 0 },
      };
      const legacyId = 'ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-0123456789ABCDEF01234567';
      const authoredId = 'ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-FEDCBA9876543210FEDCBA98';
      const rows = {
        [generatedGoal.id]: { ...base, id: generatedGoal.id, title: generatedGoal.title, goal: generatedGoal.goal },
        [legacyId]: { ...base, id: legacyId, title: 'UNDO-MEASURE-0123456789abcdef01234567', goal: 'UNDO-MEASURE-0123456789abcdef01234567\nMeasure the missing undo records for board cell CELL-LEGACY, rows C1.' },
        [authoredId]: { ...base, id: authoredId, title: 'Stored board title', goal: 'UNDO-MEASURE-fedcba9876543210fedcba98\n# Authored undo heading\nMeasure the missing undo records for board cell CELL-AUTH, rows E1.' },
        ARBITRARY: { ...base, id: 'ARBITRARY', title: 'Arbitrary board title', goal: 'no heading' },
      };
      writeFileSync(join(shipDir, 'ledger.json'), JSON.stringify({ goals: rows, batches: {}, pregates: {} }));
      const round1 = await nodeShipRound(d);
      const round2 = await nodeShipRound(d);
      const shipped = { ...round1.shipped, ...round2.shipped };

      const expectedTitles = [
        'Measure missing undo records for CASE-REPAIR-EAE33201-23187-1',
        'UNDO-MEASURE-0123456789abcdef01234567',
        'Authored undo heading',
      ];
      if (JSON.stringify(sent) !== JSON.stringify(expectedTitles)) {
        return simWorldFailure(`C1/W2/W4: expected shipped titles ${JSON.stringify(expectedTitles)}, got ${JSON.stringify(sent)}`, 'shipped titles mismatch');
      }
      if (shipped[legacyId] !== '#102') {
        return simWorldFailure(`W2: expected legacy goal to ship as #102, got ${String(shipped[legacyId])}`, 'legacy ship refused');
      }
      if (!shipped.ARBITRARY?.includes('Goal heading is missing')) {
        return simWorldFailure(`W3: expected arbitrary headingless goal refusal, got ${String(shipped.ARBITRARY)}`, 'arbitrary not refused');
      }

      ctx.recorder.event('undo.measurement.heading.verified', {
        generatedHeading,
        legacyShipped: shipped[legacyId],
        authoredHeading: sent[2],
        arbitraryRefused: true,
      });
      return { ok: true };
    },
  },
];
