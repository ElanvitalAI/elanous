// IMMUNE-FAILURE-OPEN-OVER-4H-KPI — failure_open_over_4h KPI row and single incident-convening on breach
import { deepStrictEqual, equal, match } from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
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
        // Each sealed promise is exercised independently through the shipped council node.
        const cases = [
          { part: 'C1.1', event: 'designation', expect: 'at_most' },
          { part: 'C1.2', event: 'overdue', expect: 'row' },
          { part: 'C1.3', event: 'overdue', expect: 'summons' },
          { part: 'E1.1', event: 'boundary', expect: 'zero' },
          { part: 'E1.2', event: 'overdue', expect: 'row' },
          { part: 'E1.3', event: 'overdue', expect: 'summons' },
          { part: 'U1.1', event: 'overdue', expect: 'row' },
          { part: 'U1.2', event: 'overdue', expect: 'summons' },
        ] as const;
        const caseErrors: string[] = [];
        for (const c of cases) {
          try {
          const caseRoot = join(root, 'sealed', c.part);
          mkdirSync(caseRoot, { recursive: true });
          let caseNow = start;
          const caseIo: CouncilIo = { ...io, now: () => caseNow };
          const caseTick = (operation: string, outputs = {}) => runCapacityCouncil(
            { nodeInput: { operation }, input: { vars: { stateRoot: caseRoot } }, outputs }, caseIo,
          );
          const check = (description: string, observed: unknown, expected: unknown) => {
            if (JSON.stringify(observed) !== JSON.stringify(expected)) {
              throw new Error(`${c.part} ${description}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
            }
          };
          if (c.event === 'designation') {
            const kpis = loadLiaisonMap()?.actors.get('RUN-DOCTOR')?.kpis;
            check('RUN-DOCTOR KPI designation is wrong', kpis?.failure_open_over_4h ?? null, c.expect);
            continue;
          }
          recordFailure(`Sealed ${c.part}`, { kind: 'loop' }, caseRoot, start);
          caseNow = start + 4 * 60 * 60_000;
          await caseTick('gather');
          const baselineAct = await caseTick('act');
          await caseTick('minutes', { act: baselineAct });
          if (c.event === 'overdue') caseNow++;
          const gathered = await caseTick('gather');
          const checked = JSON.parse(readFileSync(join(councilHomeOf(caseRoot), 'checked.json'), 'utf8'));
          const subject = failures(caseRoot)[0]!.id;
          if (c.expect === 'zero') {
            check('exactly four hours was counted overdue', checked.failureKpi.value, 0);
            check('exactly four hours was counted by the KPI query', failureNumbers(caseRoot, caseNow).failure_open_over_4h, 0);
            check('exactly four hours caused a summons', checked.failureSummons, false);
          } else if (c.expect === 'row') {
            check('overdue KPI value is wrong', checked.failureKpi.value, 1);
            check('overdue KPI row is wrong', checked.failureKpi, {
              kpi: 'failure_open_over_4h', value: 1, target: 0, breached: true, subjects: [subject],
            });
          } else {
            check('overdue failure did not convene the council', gathered.due, 1);
            check('overdue failure did not trigger a summons', checked.failureSummons, true);
            const act = await caseTick('act');
            await caseTick('minutes', { act });
            const rows = readRx(rxPath(caseRoot, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()))
              .filter(r => r.kpi === 'failure_open_over_4h');
            check('summons count is wrong', rows.length, 1);
            check('summons owner is wrong', rows[0]?.actor ?? null, 'RUN-DOCTOR');
          }
          } catch (error) {
            caseErrors.push(error instanceof Error ? error.message : String(error));
          }
        }
        if (caseErrors.length) {
          // Equal failures share one product behavior; report every affected part on the first line.
          const groups = new Map<string, string[]>();
          for (const error of caseErrors) {
            const space = error.indexOf(' ');
            const detail = error.slice(space + 1);
            groups.set(detail, [...(groups.get(detail) ?? []), error.slice(0, space)]);
          }
          throw new Error([...groups].map(([detail, parts]) => `${parts.join(', ')} ${detail}`).join('; ') + '.');
        }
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
        return simWorldFailure(error instanceof Error ? error.message : String(error), 'immune-failure-open-over-4h-kpi failed');
      }
    },
  },
];
