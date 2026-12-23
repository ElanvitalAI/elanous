// IMMUNE-FAILURE-OPEN-OVER-4H-KPI — failure_open_over_4h KPI row and single incident-convening on breach
import { deepStrictEqual, equal, match } from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { failureNumbers, failureOpenKpi } from '../../../kit/failure-inbox/numbers.js';
import { councilHomeOf, runCapacityCouncil, type CouncilIo } from '../../../kit/stage-capacity/council-node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMMUNE-FAILURE-OPEN-OVER-4H-KPI',
    title: 'failure_open_over_4h KPI row and single incident-convening on breach',
    async run(ctx) {
      const root = ctx.universeRoot;
      const start = Date.parse('2026-12-22T00:00:00Z');
      let now = start;
      const io: CouncilIo = {
        now: () => now,
        landTarget: () => 1,
        output: { pulls: () => [], git: () => '' },
        doctorBase: () => ({ idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null }),
      };
      const tick = (operation: string, outputs = {}) => runCapacityCouncil(
        { nodeInput: { operation }, input: { vars: { stateRoot: root } }, outputs },
        io,
      );
      const read = (file: string) => JSON.parse(readFileSync(join(councilHomeOf(root), file), 'utf8'));
      const finish = async () => {
        const act = await tick('act');
        await tick('minutes', { act });
      };
      const orders = () => readRx(rxPath(root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()))
        .filter(r => r.kpi === 'failure_open_over_4h');

      try {
        // 1. At exactly 4h, failure is not overdue (> 4h): KPI is 0 and no summons.
        recordFailure('Synthetic stalled repair', { kind: 'loop' }, root, start);
        now = start + 4 * 60 * 60_000;
        equal(failureNumbers(root, now).failure_open_over_4h, 0);
        deepStrictEqual(failureOpenKpi(root, now), {
          kpi: 'failure_open_over_4h',
          value: 0,
          target: 0,
          breached: false,
          subjects: [],
        });
        await tick('gather');
        equal(read('checked.json').failureKpi.value, 0);
        equal(read('checked.json').failureSummons, false);
        await finish();
        equal(orders().length, 0);

        // 2. At 4h + 1ms, failure breaches > 4h: KPI row is visible and convenes recovery once.
        now += 1;
        equal(failureNumbers(root, now).failure_open_over_4h, 1);
        equal((await tick('gather')).due, 1);
        equal(read('checked.json').failureSummons, true);
        deepStrictEqual(read('agenda.json').failureKpi, {
          kpi: 'failure_open_over_4h',
          value: 1,
          target: 0,
          breached: true,
          subjects: [failures(root)[0]!.id],
        });
        await finish();

        const lastTick = read('last-tick.json');
        equal(lastTick.failureKpi.value, 1);
        match(lastTick.line, /failure_open_over_4h: 1 \(target <= 0\)/);
        equal(orders().length, 1);
        equal(orders()[0]!.actor, 'RUN-DOCTOR');
        match(orders()[0]!.door, /Convene recovery triage/);
        ctx.recorder.event('kpi.breach.convened', { kpi: 'failure_open_over_4h', orders: orders().length });

        // 3. Subsequent tick with same overdue failure does not re-convene.
        now += 60_000;
        equal((await tick('gather')).due, 0);
        equal(orders().length, 1);

        // 4. Closing the failure clears the KPI; a new overdue failure convenes once more.
        const row = failures(root)[0]!;
        appendFileSync(
          join(root, 'failure-inbox.jsonl'),
          JSON.stringify({ ...row, status: 'closed', closed: now, proof: 'test green synthetic' }) + '\n',
        );
        equal(failureNumbers(root, now).failure_open_over_4h, 0);
        equal((await tick('gather')).due, 0);
        equal(read('checked.json').failureKpi.value, 0);

        recordFailure('Synthetic second stalled repair', { kind: 'loop' }, root, start);
        equal((await tick('gather')).due, 1);
        await finish();
        equal(orders().length, 2);

        ctx.recorder.event('simkit.metric', {
          tasks: 4,
          completed: 4,
          hints: 0,
          calls: 4,
          timeMs: now - start,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), 'immune-failure-open-over-4h-kpi failed');
      }
    },
  },
];
