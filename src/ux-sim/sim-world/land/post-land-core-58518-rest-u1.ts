import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { liveSelfBreachTick, selfBreachLogPath, type SelfRow } from '../../../kit/elan-organ/self-breach-act.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { foldStageTable, type StageReadings } from '../../../kit/stage-capacity/index.js';
import { loadStageCapacity, writeTable } from '../../../kit/stage-capacity/live.js';
import { simWorldScenarios as mail483281Scenarios } from '../supervisors/tc-mail-483281.js';
import { simWorldScenarios as mail492274Scenarios } from '../supervisors/tc-mail-492274.js';
import { simWorldScenarios as restE1Scenarios } from './post-land-core-58518-rest-e1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'POST-LAND-CORE-58518-REST-U1',
    title: 'Reproduce reported #58518 failures with synthetic inputs',
    async run(ctx) {
      const organ = loadOrgans().find(entry => entry.spec?.id === 'tc')?.spec;
      if (!organ) return simWorldFailure('TC organ missing');

      // C1: Reproduce all reported #58518 mail/land failures via their synthetic-input scenes.
      const mail492274 = mail492274Scenarios.find(scene => scene.id === 'TC-MAIL-492274');
      if (!mail492274) return simWorldFailure('TC-MAIL-492274 missing');
      const mail492274Result = await mail492274.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'tc-mail-492274') });
      if (!mail492274Result.ok) return simWorldFailure(`TC-MAIL-492274 regression: ${mail492274Result.diff ?? mail492274Result.reason ?? 'failed'}`);

      const missingCounts = mail483281Scenarios.find(scene => scene.id === 'TC-MAIL-483281-MISSING-COUNTS');
      if (!missingCounts) return simWorldFailure('TC-MAIL-483281-MISSING-COUNTS missing');
      const missingCountsResult = await missingCounts.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'missing-counts') });
      if (!missingCountsResult.ok) return simWorldFailure(`TC-MAIL-483281-MISSING-COUNTS regression: ${missingCountsResult.diff ?? missingCountsResult.reason ?? 'failed'}`);

      // E1: Already-delivered POST-LAND-CORE-58518 pieces (REST-E1 and GOAL-POST-LAND-CORE-58518-PROOF) stay intact.
      const restE1 = restE1Scenarios.find(scene => scene.id === 'POST-LAND-CORE-58518-REST-E1');
      if (!restE1) return simWorldFailure('POST-LAND-CORE-58518-REST-E1 missing');
      const restE1Result = await restE1.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'rest-e1') });
      if (!restE1Result.ok) return simWorldFailure(`POST-LAND-CORE-58518-REST-E1 regression: ${restE1Result.diff ?? restE1Result.reason ?? 'failed'}`);

      // U1: Synthetic #58518 inputs at the real entry points (intakeOrganMail + foldStageTable/liveSelfBreachTick).
      const u1MailRoot = join(ctx.universeRoot, 'u1-mail');
      const now = new Date('2026-12-29T00:00:00Z');
      let acked = false;
      const replies: Array<{ to: string; from: string; text: string; id: number }> = [];
      const filed: string[] = [];
      const mailPort = ctx.recorder.wrapSeams({
        unread: () => acked ? [] : [{
          id: 58518,
          from: 'REVIEW-LOOP',
          kind: 'request' as const,
          body: '[판정 집사 · 필수 반송] POST-LAND-CORE-58518: synthetic #58518 reproducer without production data',
        }],
        reply: (to: string, from: string, text: string, id: number) => { replies.push({ to, from, text, id }); },
        ack: () => { acked = true; },
        fileGoal: (cell: string) => { filed.push(cell); return cell; },
      });
      const convener = convenerOf(organ).agent ?? 'tc-super-agent';
      intakeOrganMail(organ, convener, u1MailRoot, now, mailPort);
      intakeOrganMail(organ, convener, u1MailRoot, now, mailPort);
      const u1MailRows = readRx(prescriptionsPath(u1MailRoot, organ.id)).filter(row => row.id === 'tc:mail#58518');
      if (acked || replies.length !== 1 || filed.length !== 0 || u1MailRows.length !== 1 || u1MailRows[0]?.status !== 'open' || !u1MailRows[0]?.why?.includes('cause not known')) {
        return simWorldFailure('u1-mail-unexpected-state', JSON.stringify({ acked, replies, filed, u1MailRows }));
      }

      const u1StageRoot = join(ctx.universeRoot, 'u1-stage');
      const readings: StageReadings = {
        claimable: 1000, handsWorking: 1000, handsLive: 1000, idleWithWork: 0, submitsPerHour: 1000,
        pregateGreensPerHour: 1000, pregateRedsPerHour: 0, pregateWaiting: 0, pregateOldestMin: 0, pregateRoom: 1000,
        reviewRequestsPerHour: 1000, reviewResultsPerHour: 1000, reviewWaiting: 0, reviewOldestMin: 0, trainTakenPerHour: 1000, trainQueue: 100, landsPerHour: 4,
        flow: { pregate: { running: 0 }, judge: { throughput: 1000, queue: 0 }, 'rail-install': { throughput: 1000, queue: 0 } },
        window: { taken: 100, landed: 100, reviewResults: 100, reviewPassed: 100, pregateDone: 100, pregateGreen: 100, submits: 100, handsWorkingMean: 1000 },
        reviewers: [],
      };
      const table = foldStageTable(readings, 50, loadStageCapacity(undefined, undefined, u1StageRoot), now.getTime());
      writeTable(u1StageRoot, table);
      const tick = liveSelfBreachTick(u1StageRoot, 'train-manager', now);
      let rows: SelfRow[];
      try {
        rows = readFileSync(selfBreachLogPath(u1StageRoot, 'TRAIN-MANAGER'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as SelfRow);
      } catch (error) {
        return simWorldFailure('u1-self-breach-log-unreadable', String(error));
      }
      const repairRows = rows.filter(row => row.lever === 'land-repair-lane' && ['intent', 'pulled', 'failed'].includes(row.result));
      if (table.verdict.state !== 'held' || table.verdict.front !== null || tick.why !== null || tick.result?.flow?.value !== null || tick.result?.breached !== null) {
        return simWorldFailure('u1-stage-must-hold-unmeasured', JSON.stringify({ verdict: table.verdict, tick }));
      }
      if (!rows.some(row => row.result === 'held' && row.kpi === 'train_throughput') || repairRows.length !== 0) {
        return simWorldFailure('u1-stage-must-not-execute-repair', JSON.stringify({ rows }));
      }

      ctx.recorder.event('post-land-core-58518-rest-u1', {
        u1MailRows: u1MailRows.length,
        u1Replies: replies.length,
        u1Verdict: table.verdict.state,
        u1RepairRows: repairRows.length,
      });
      return { ok: true };
    },
  },
];
