// STAGE-RED-CAUSE-TRAIN — Exclude train-parked PRs from boardable queue and clear train from CEO ticks
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { boardableQueue } from '../../../kit/bottleneck-doctor/live.js';
import { runCeoTick } from '../../../kit/op-mandate/live.js';
import { gatherCauses } from '../../../kit/stage-capacity/causes.js';
import { loadStageCapacity, stageCapacityTick, tailSince } from '../../../kit/stage-capacity/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'STAGE-RED-CAUSE-TRAIN',
    title: 'Exclude train-parked PRs from boardable queue and clear train from CEO ticks',
    async run(ctx) {
      const root = ctx.universeRoot;
      const t0 = Date.parse('2026-12-25T02:00:00Z');
      const at = (tick: number) => t0 + tick * 15 * 60_000;
      const writeJsonl = (rel: string, rows: object[]) => {
        const p = join(root, rel);
        mkdirSync(join(p, '..'), { recursive: true });
        writeFileSync(p, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      };
      const writeJson = (rel: string, value: unknown) => {
        const p = join(root, rel);
        mkdirSync(join(p, '..'), { recursive: true });
        writeFileSync(p, JSON.stringify(value));
      };
      const headOf = (pr: number) => pr.toString(16).padStart(40, 'a');

      const seedState = (nowMs: number) => {
        const ts = new Date(nowMs - 60_000).toISOString();
        const olderTs = new Date(nowMs - 2 * 3_600_000).toISOString();

        // 138 queued PRs in hq-lane.queue:
        // - PRs 1..27: parked in train.jsonl with review-failed (AUTHOR)
        // - PRs 28..112: parked in train.jsonl with review-pending (85 PRs)
        // - PRs 113..138: unparked & boardable (26 PRs < threshold 36)
        mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
        const queueLines = Array.from({ length: 138 }, (_, i) => {
          const pr = i + 1;
          return `${pr}|p1 head=${headOf(pr).slice(0, 12)} receipt=${pr}-${headOf(pr).slice(0, 12)}-r1`;
        });
        writeFileSync(join(root, 'land-graph', 'train', 'hq-lane.queue'), queueLines.join('\n') + '\n');

        // 119 landed/taken in the last hour, plus 51 earlier takes that did not land -> train_success = 119 / 170 = 0.7 -> target = 100 / 0.7 = 142.9
        const takenRecent = Array.from({ length: 119 }, (_, i) => 1001 + i);
        const takenEarlierFail = Array.from({ length: 51 }, (_, i) => 2001 + i);
        const parkedReviewFail = Array.from({ length: 27 }, (_, i) => ({
          at: ts, event: 'train.parked', pr: i + 1, head: headOf(i + 1),
          why: `review hold (queued): review fail by terra on ${headOf(i + 1).slice(0, 12)}`,
        }));
        const parkedReviewPending = Array.from({ length: 85 }, (_, i) => ({
          at: ts, event: 'train.parked', pr: 28 + i, head: headOf(28 + i),
          why: 'review pending before boarding: no clearing review on this head',
        }));

        writeJsonl('land-graph/train.jsonl', [
          { at: olderTs, event: 'train.take', prs: takenEarlierFail },
          { at: ts, event: 'train.take', prs: takenRecent },
          ...takenRecent.map(pr => ({ at: ts, event: 'train.landed', pr })),
          ...parkedReviewFail,
          ...parkedReviewPending,
        ]);

        // Review results: 27 fail verdicts for PRs 1..27, plus enough passes so review_pass = 0.5
        mkdirSync(join(root, 'review-results'), { recursive: true });
        for (let i = 0; i < 27; i++) {
          const pr = i + 1;
          const head = headOf(pr);
          writeJson(`review-results/pr-${pr}-${head.slice(0, 12)}-r1.json`, {
            pr, headCommit: head, at: ts, verdict: 'fail', reviewed: true, mustFix: ['fix'],
          });
        }
        writeJsonl('stage-ledger/review.jsonl', [
          ...Array.from({ length: 27 }, (_, i) => ({
            at: ts, subject: `${i + 1}@${headOf(i + 1)}`,
            meta: { state: 'result', reviewed: true, verdict: 'fail', disposition: 'author-card' },
          })),
          ...Array.from({ length: 27 }, (_, i) => ({
            at: ts, subject: `${3001 + i}@${headOf(3001 + i)}`,
            meta: { state: 'result', reviewed: true, verdict: 'pass', disposition: 'clear' },
          })),
        ]);

        writeJsonl('gate-desk/events.jsonl', Array.from({ length: 130 }, (_, i) => [
          { at: ts, kind: 'pregate-light', by: 'HAND-01', key: `k-${i}`, ev: 'submitted' },
          { at: ts, kind: 'pregate-light', by: 'HAND-01', key: `k-${i}`, ev: 'done', rc: 0 },
        ]).flat());

        writeJson('loop-agents/dsp/working-hands.json', {
          at: ts, rosterReady: 100, facet: { working: 34, idle: 0, stalled: 0, ready: 100 },
        });
        writeJson('fed-state/snapshots/latest.json', {
          at: ts, totals: { hands: { working: 34, idle: 0, stalled: 0, noPane: 0 } }, seats: [],
        });
        writeJson('fed-state/snapshots/situation.json', { at: ts, readyCells: 100 });
      };

      const closedOutput = (nowMs: number) => {
        const ts = new Date(nowMs - 60_000).toISOString();
        return { pulls: () => [], closed: () => Array.from({ length: 119 }, () => ({ closed_at: ts, merged_at: ts })), git: () => null };
      };

      // Tick 1: verify cause counts (27/112 review-failed), boardableQueue excludes 112 parked PRs (138 -> 26 < 36), and CEO tick 1 omits train.
      seedState(at(0));
      const policy = loadStageCapacity(undefined, undefined, root);
      const causeCounts = gatherCauses(root, at(0), policy, { pregate: [], pregateWhole: true, landed: [], tailSince });
      const trainCauses = causeCounts.train?.counts ?? [];
      const parkedTotal = trainCauses.reduce((sum, c) => sum + c.n, 0);
      const reviewFailedCount = trainCauses.find(c => c.id === 'review-failed')?.n ?? 0;

      const queue1 = boardableQueue(root, {} as NodeJS.ProcessEnv);
      const table1 = stageCapacityTick(root, at(0), 100, {
        idleWithWork: 0, pregateWaiting: 0, pregateRoom: 10, landsPerHour: 119, landsSource: 'train', trainQueue: queue1,
        reviewWaiting: [85],
      });
      const ceo1 = await runCeoTick({
        root, nowMs: at(0), version: '0.4.27',
        door: () => ({ rc: 0, out: '#1' }),
        ports: { fedKpi: () => ({ landedPerHour: 119 }), loadPerCpu: () => 0.5 },
      });

      // Tick 2: verify the second consecutive CEO tick also omits train.
      seedState(at(1));
      const queue2 = boardableQueue(root, {} as NodeJS.ProcessEnv);
      const table2 = stageCapacityTick(root, at(1), 100, {
        idleWithWork: 0, pregateWaiting: 0, pregateRoom: 10, landsPerHour: 119, landsSource: 'train', trainQueue: queue2,
        reviewWaiting: [85],
      });
      const ceo2 = await runCeoTick({
        root, nowMs: at(1), version: '0.4.27',
        door: () => ({ rc: 0, out: '#2' }),
        ports: { fedKpi: () => ({ landedPerHour: 119 }), loadPerCpu: () => 0.5 },
      });

      const train1 = table1.stages.find(s => s.id === 'train')!;
      const train2 = table2.stages.find(s => s.id === 'train')!;

      const actual = {
        parkedTotal,
        reviewFailedCount,
        boardableQueue1: queue1,
        train1Value: train1.value,
        train1Target: train1.target,
        train1QueueNeed: train1.queueNeed,
        train1Red: train1.red,
        train1Starved: train1.starved,
        tick1HasTrain: ceo1.deviations.some(d => d.key === 'stage-red:train'),
        boardableQueue2: queue2,
        train2Red: train2.red,
        tick2HasTrain: ceo2.deviations.some(d => d.key === 'stage-red:train'),
      };
      const expected = {
        parkedTotal: 112,
        reviewFailedCount: 27,
        boardableQueue1: 26,
        train1Value: 119,
        train1Target: 142.9,
        train1QueueNeed: 36,
        train1Red: false,
        train1Starved: true,
        tick1HasTrain: false,
        boardableQueue2: 26,
        train2Red: false,
        tick2HasTrain: false,
      };
      ctx.recorder.event('stage-red-cause-train', { actual, expected });
      return JSON.stringify(actual) === JSON.stringify(expected)
        ? { ok: true }
        : { ok: false, reason: 'train queue still includes parked PRs or train listed on CEO ticks', diff: `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}` };
    },
  },
];
