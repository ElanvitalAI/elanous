// RX-LEDGER-1 — direct run() of src/kit/elan-ledger/index.ts against fake devices in ctx.universeRoot.
// Every triage writes a prescription (role address · door · due · verify · succession · treg). The outcome
// closes it. The conformity report names the elan without a v2 block and stops neither elan.
import { join } from 'node:path';
import { readRx, reportNonCompliant, run } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-09T10:00:00.000Z');
const DUE = '2026-12-09T10:20:00.000Z';

function fail(reason: string, diff: string): SimWorldScenarioOutcome {
  return { ok: false, reason, diff };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-RX-LEDGER-PROOF',
    title: 'Real triage prescriptions close and missing-v2 elans remain running and reported',
    async run(ctx): Promise<SimWorldScenarioOutcome> {
      const devices = {
        'TRAIN-MANAGER': { running: true, v2: { actors: { doors: ['land.park'] } } },
        'LEGACY-ELAN': { running: true },
      };

      const out = await run({
        universeRoot: ctx.universeRoot,
        family: 'default',
        vars: { elan: 'train-manager' },
        now: T0,
        read: (kpi) => (kpi === 'lands_per_hour' ? 24 : null),
        triage: [{
          id: 'rx-land-1', elan: 'TRAIN-MANAGER', kpi: 'lands_per_hour', symptom: 'land stage red',
          actor: 'role:TRAIN-MANAGER/park', door: 'land.park', due: DUE, verify: 'lands_per_hour >= 22',
          succession: ['TRAIN-MANAGER-DEPUTY'], treg: 'none',
        }],
        outcomes: [{ rx: 'rx-land-1', by: 'role:TRAIN-MANAGER/park', outcome: 'done' }],
      });
      const rx = out.prescriptions[0];
      const closed = out.steps.find(step => step.id === 'rx-land-1');
      if (!rx || rx.actor !== 'role:TRAIN-MANAGER/park' || rx.door !== 'land.park' || rx.due !== '2026-12-09T10:20:00.000Z'
        || rx.verify !== 'lands_per_hour >= 22' || rx.succession.join('>') !== 'TRAIN-MANAGER-DEPUTY>OP>DIRECTOR'
        || rx.treg !== 'none') {
        return fail('prescription-fields', JSON.stringify(rx ?? null));
      }
      if (out.outcomes[0]?.status !== 'done' || closed?.to !== 'verified') {
        return fail('outcome-did-not-close', JSON.stringify({ outcome: out.outcomes[0]?.status ?? null, to: closed?.to ?? null }));
      }
      // The simulated scheduler uses the same device state that conformity reporting receives.
      const tick = async (elan: keyof typeof devices, phase: 'before' | 'after') => {
        if (!devices[elan]?.running) return null;
        const id = `${elan}-${phase}`;
        await run({
          universeRoot: ctx.universeRoot, family: 'default', vars: { elan }, now: T0,
          read: () => 24,
          triage: [{ id, elan, kpi: 'lands_per_hour', symptom: 'tick', actor: 'role:OPS/tick',
            door: 'tick', due: DUE, verify: 'lands_per_hour >= 22', succession: [], treg: 'none' }],
          outcomes: [{ rx: id, by: 'role:OPS/tick', outcome: 'done' }],
        });
        const ledger = join(ctx.universeRoot, 'elan', elan.toLowerCase(), 'rx.jsonl');
        return readRx(ledger).map(row => [row.id, row.status]);
      };
      const before = [await tick('TRAIN-MANAGER', 'before'), await tick('LEGACY-ELAN', 'before')];
      const report = reportNonCompliant(devices);
      const after = [await tick('TRAIN-MANAGER', 'after'), await tick('LEGACY-ELAN', 'after')];
      const expectedBefore = [
        [['rx-land-1', 'verified'], ['TRAIN-MANAGER-before', 'verified']],
        [['LEGACY-ELAN-before', 'verified']],
      ];
      const expectedAfter = [
        [['rx-land-1', 'verified'], ['TRAIN-MANAGER-before', 'verified'], ['TRAIN-MANAGER-after', 'verified']],
        [['LEGACY-ELAN-before', 'verified'], ['LEGACY-ELAN-after', 'verified']],
      ];
      if (report.reported.join(',') !== 'LEGACY-ELAN' || report.stopped.length !== 0
        || JSON.stringify(before) !== JSON.stringify(expectedBefore) || JSON.stringify(after) !== JSON.stringify(expectedAfter)) {
        return fail('conformity-stopped-or-missed', JSON.stringify({ report, before, after }));
      }
      ctx.recorder.event('rx-ledger-lifecycle', { id: rx.id, status: closed.to, reported: report.reported, stopped: report.stopped, before, after });
      return { ok: true };
    },
  },
];
