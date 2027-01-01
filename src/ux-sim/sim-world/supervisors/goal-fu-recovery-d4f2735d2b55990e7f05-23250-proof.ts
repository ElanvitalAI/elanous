// GOAL-FU-RECOVERY-D4F2735D2B55990E7F05-23250-PROOF — Undo measurement goals carry a goal heading and ship via HQ
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { enqueueUndoMeasurement } from '../../../kit/undo-records/measurement-goal.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, registerManualShipBatch, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { goalHeading } from '../../../worker/goal-heading.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-D4F2735D2B55990E7F05-23250-PROOF',
    title: 'Undo measurement goals carry a goal heading and ship via HQ',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'state');
      const conductorDir = join(stateRoot, 'loop-agents/fleet-conductor');
      mkdirSync(conductorDir, { recursive: true });
      const ok = enqueueUndoMeasurement(stateRoot, { cell: 'CELL-RECOVER-1', rows: ['C1'] });
      if (!ok) return simWorldFailure('enqueueUndoMeasurement returned false');

      const policy = loadFleetConductorPolicy();
      const now = new Date('2026-12-31T20:10:00.000Z');
      const sent: { goalId: string; title: string }[] = [];
      const head = 'a'.repeat(40);
      const initialLedger = JSON.parse(readFileSync(join(conductorDir, 'ledger.json'), 'utf8')) as {
        goals: Record<string, { id: string; title: string; goal?: string; status: string; kind: string; version: string; priority: string; done: string; route: string; why: string; attempts: number; at: string; triedHosts: string[]; batch?: string; ship?: { host: string; branch: string; tries: number } }>;
        batches: Record<string, unknown>;
        pregates: Record<string, unknown>;
      };
      const enqueued = Object.values(initialLedger.goals)[0];
      if (!enqueued) return simWorldFailure('enqueued undo measurement goal missing from ledger');
      const authoredHeading = goalHeading(enqueued.goal);
      if (!authoredHeading) return simWorldFailure('enqueued undo measurement goal lacks a Markdown level-1 heading', JSON.stringify(enqueued.goal));

      // Also verify an already-enqueued headingless UNDO-MEASURE-* row ships with its title,
      // while an arbitrary headingless goal is still refused.
      const legacyId = 'ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-58BFAD5DD7A0731FBAEBD226';
      const legacyTitle = 'UNDO-MEASURE-58BFAD5DD7A0731FBAEBD226';
      initialLedger.goals[legacyId] = {
        ...enqueued,
        id: legacyId,
        title: legacyTitle,
        goal: `${legacyTitle}\nMeasure the missing undo records for board cell CELL-LEGACY, rows C1.`,
        status: 'ship',
        ship: { host: 'spot-gcp-12282133-ae3fdfe0', branch: 'capsule/86258eba-936', tries: 0 },
      };
      initialLedger.goals['ARBITRARY-NO-HEADING'] = {
        ...enqueued,
        id: 'ARBITRARY-NO-HEADING',
        title: 'Some arbitrary title',
        goal: 'arbitrary text without heading',
        status: 'ship',
        ship: { host: 'spot-gcp-12282133-ae3fdfe0', branch: 'capsule/00000000-000', tries: 0 },
      };
      writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify(initialLedger));

      const ports = {
        hosts: () => ['spot-gcp-12282133-ae3fdfe0'],
        preemptible: () => true,
        readBatch: () => JSON.stringify({
          plan: { slots: { slots: 1 } },
          envelopes: [{
            id: enqueued.id,
            state: 'done',
            summary: `CAPSULE_SHIP ${enqueued.id} branch=capsule/032b322a-edb head=${head}`,
          }],
        }),
        shipToHq: (input: { goalId: string; title: string }) => {
          sent.push({ goalId: input.goalId, title: input.title });
          return { ok: true, pr: sent.length === 1 ? 701 : 702, head };
        },
      } as unknown as ConductorPorts;

      const deps = { dir: conductorDir, now, policy, ports, runId: 'undo-heading-proof' } as ConductorDeps;
      const ledgerBeforeHarvest = readLedger(deps);
      ledgerBeforeHarvest.goals[enqueued.id]!.status = 'placed';
      ledgerBeforeHarvest.goals[enqueued.id]!.batch = 'b-undo';
      ledgerBeforeHarvest.batches['b-undo'] = {
        id: 'b-undo',
        host: 'spot-gcp-12282133-ae3fdfe0',
        account: null,
        state: 'placed',
        ship: true,
        goals: [enqueued.id],
        at: now.toISOString(),
      };
      writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify(ledgerBeforeHarvest));

      nodeHarvest(deps);
      const shipped = await nodeShipRound(deps);
      const after = readLedger(deps);

      if (!shipped.queued.includes(701) || !shipped.queued.includes(702)) {
        return simWorldFailure('undo measurement goals did not ship via HQ', JSON.stringify({ shipped, sent }));
      }
      if (!sent.some(s => s.goalId === enqueued.id && s.title === authoredHeading)) {
        return simWorldFailure('fresh undo measurement goal did not ship with its authored heading', JSON.stringify({ sent, authoredHeading }));
      }
      if (!sent.some(s => s.goalId === legacyId && s.title === legacyTitle)) {
        return simWorldFailure('legacy headingless UNDO-MEASURE goal did not ship with its title', JSON.stringify({ sent }));
      }
      if (!after.goals['ARBITRARY-NO-HEADING']?.ship?.why?.includes('Goal heading is missing; pull request creation refused.')) {
        return simWorldFailure('arbitrary headingless goal was not refused', JSON.stringify(after.goals['ARBITRARY-NO-HEADING']?.ship));
      }

      ctx.recorder.event('undo.measure.shipped', { enqueuedId: enqueued.id, authoredHeading, legacyId, sentCount: sent.length });
      return { ok: true };
    },
  },
];
