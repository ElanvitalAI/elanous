import { deepStrictEqual, equal, match } from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordFailure, failures } from '../../../kit/failure-inbox/index.js';
import { runCapacityCouncil, councilHomeOf, type CouncilIo } from '../../../kit/stage-capacity/council-node.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { liaisonOwner } from '../../../kit/stage-capacity/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-FAILURE-OPEN-OVER-4H-KPI-PROOF',
  title: 'An overdue failure publishes a KPI and convenes recovery once',
  async run({ universeRoot: root }) {
    const start = Date.parse('2026-12-20T00:00:00Z');
    let now = start;
    const io: CouncilIo = { now: () => now, landTarget: () => 1,
      output: { pulls: () => [], git: () => '' },
      doctorBase: () => ({ idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null }) };
    const tick = (operation: string, outputs = {}) => runCapacityCouncil({ nodeInput: { operation },
      input: { vars: { stateRoot: root } }, outputs }, io);
    const read = (file: string) => JSON.parse(readFileSync(join(councilHomeOf(root), file), 'utf8'));
    const finish = async () => { const act = await tick('act'); await tick('minutes', { act }); };
    const kpi = 'failure_open_over_4h';
    try {
      recordFailure('Synthetic stalled repair', { kind: 'loop' }, root, start);
      now = start + 4 * 60 * 60_000;
      await tick('gather'); // A regular meeting at exactly four hours; not overdue.
      equal(read('checked.json').failureKpi.value, 0);
      equal(read('checked.json').failureSummons, false);
      await finish();
      now += 1;
      equal((await tick('gather')).due, 1); // Must bypass the fresh meeting's cadence.
      equal(read('checked.json').failureSummons, true);
      deepStrictEqual(read('agenda.json').failureKpi, { kpi, value: 1, target: 0, breached: true,
        subjects: [failures(root)[0]!.id] });
      await finish();
      const orders = () => readRx(rxPath(root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy())).filter(r => r.kpi === kpi);
      equal(orders().length, 1);
      equal(orders()[0]!.actor, liaisonOwner('failure-inbox'));
      match(orders()[0]!.door, /Convene recovery triage/);
      equal(read('last-tick.json').failureKpi.value, 1);
      now += 60_000;
      equal((await tick('gather')).due, 0);
      equal(orders().length, 1);
      // A real inbox closure revision removes the incident from the next measurement.
      const row = failures(root)[0]!;
      appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...row, status: 'closed', closed: now, proof: 'test green synthetic' }) + '\n');
      equal((await tick('gather')).due, 0);
      equal(read('checked.json').failureKpi.value, 0);
      // A new incident must summon even if a prior breach already convened this hour.
      recordFailure('Synthetic second stalled repair', { kind: 'loop' }, root, start);
      equal((await tick('gather')).due, 1);
      await finish();
      equal(orders().length, 2);
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
