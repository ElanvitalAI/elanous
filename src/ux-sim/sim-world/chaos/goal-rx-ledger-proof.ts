// RX-LEDGER-1 — direct run() of src/kit/elan-ledger/index.ts against fake devices in ctx.universeRoot.
// Every triage writes a prescription (role address · door · due · verify · succession · treg). The outcome
// closes it. The conformity report names the elan without a v2 block and stops neither elan.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportNonCompliant, run } from '../../../kit/elan-ledger/index.js';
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
      const compliant = join(ctx.universeRoot, 'elans', 'compliant');
      const missing = join(ctx.universeRoot, 'elans', 'missing-v2');
      mkdirSync(compliant, { recursive: true });
      mkdirSync(missing, { recursive: true });
      writeFileSync(join(compliant, 'tick.json'), JSON.stringify({ elan: 'TRAIN-MANAGER', running: true, at: T0.toISOString() }));
      writeFileSync(join(missing, 'tick.json'), JSON.stringify({ elan: 'LEGACY-ELAN', running: true, at: T0.toISOString() }));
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
      if (!rx || rx.actor !== 'role:TRAIN-MANAGER/park' || rx.door !== 'land.park' || rx.due !== DUE
        || rx.verify !== 'lands_per_hour >= 22' || rx.succession.join('>') !== 'TRAIN-MANAGER-DEPUTY>OP>DIRECTOR'
        || rx.treg !== 'none') {
        return fail('prescription-fields', JSON.stringify(rx ?? null));
      }
      if (out.outcomes[0]?.status !== 'done' || closed?.to !== 'verified') {
        return fail('outcome-did-not-close', JSON.stringify({ outcome: out.outcomes[0]?.status ?? null, to: closed?.to ?? null }));
      }
      const report = reportNonCompliant(devices);
      const stillRunning = devices['TRAIN-MANAGER'].running && devices['LEGACY-ELAN'].running;
      if (report.reported.join(',') !== 'LEGACY-ELAN' || report.stopped.length !== 0 || !stillRunning) {
        return fail('conformity-stopped-or-missed', JSON.stringify({ report, stillRunning }));
      }
      ctx.recorder.event('rx-ledger-lifecycle', { id: rx.id, status: closed.to, reported: report.reported, stopped: report.stopped });
      return { ok: true };
    },
  },
];
