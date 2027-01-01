// CAUSE-ELSEWHERE-6B41CA09AC — Oldest-car fairness does not place a lower-leverage car ahead of a higher-leverage car after the score sort
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { greenMark, pickTrain, serveQueue, type QueueLine, type ServeDeps } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = join(import.meta.dir, '../../../..');
const HEAD = 'a'.repeat(40);

function basePolicy(): LandTrainPolicy {
  return parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
}

function makeCar(pr: number, score: number, opts: { p0?: boolean; stackParent?: number } = {}): Car {
  return {
    pr,
    head: HEAD,
    files: [`src/part-${pr}.ts`],
    changedLines: 1,
    priorRefusals: 0,
    receipt: `receipt-${pr}`,
    reviewCleared: true,
    leverage: { score, reasons: [`score:${score}`], p0: opts.p0 ?? false },
    ...(opts.stackParent !== undefined ? { stackParent: opts.stackParent } : {}),
  };
}

const originalScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-6B41CA09AC',
    title: 'Oldest-car fairness does not place a lower-leverage car ahead of a higher-leverage car after the score sort',
    async run(ctx) {
      const shipped = basePolicy();
      const freshFirst = shipped.train.freshFirst ?? 5;

      // C1: pickTrain with >freshFirst higher-leverage newer cars (score 100) and 1 lower-leverage oldest car (score 10)
      const newerPrs = Array.from({ length: freshFirst + 2 }, (_, i) => 200 + i);
      const oldestPr = 101;
      const lines: QueueLine[] = [
        ...newerPrs.map((pr, i) => ({ pr, note: `sim${greenMark(Date.UTC(2026, 11, 24, 1, i + 1))}` })),
        { pr: oldestPr, note: `sim${greenMark(Date.UTC(2026, 11, 24, 0, 1))}` },
      ];
      let queueRows = lines.map((l) => ({ ...l }));
      const queue = {
        read: () => queueRows.map((l) => ({ ...l })),
        take: (prs: readonly number[]) => { queueRows = queueRows.filter((l) => !prs.includes(l.pr)); },
        requeue: (back: readonly QueueLine[]) => { queueRows = [...back, ...queueRows]; },
      };
      const policyC1: LandTrainPolicy = {
        ...shipped,
        train: { ...shipped.train, maxCars: newerPrs.length + 1, minCars: 1, freshFirst },
      };
      const picked = await pickTrain(
        {
          queue,
          resolve: async (prs) => ({
            cars: prs.map((pr) => makeCar(pr, pr === oldestPr ? 10 : 100)),
            skipped: [],
          }),
          runTrain: async () => emptyTrainResult(),
          ledger: () => {},
          wait: async () => {},
        } satisfies ServeDeps,
        policyC1,
        new Set(),
        new Set(),
      );
      const pickedPrs = picked.map((c) => c.pr);
      const pickedScores = picked.map((c) => c.leverage?.score ?? 0);
      const c1Ok = pickedPrs.length === newerPrs.length + 1 && pickedPrs[pickedPrs.length - 1] === oldestPr;
      ctx.recorder.event('c1.pickTrain', { pickedPrs, pickedScores, c1Ok });
      if (!c1Ok) {
        return simWorldFailure(
          `oldest lower-leverage car #${oldestPr} placed ahead of higher-leverage cars`,
          `pickedPrs=${JSON.stringify(pickedPrs)} pickedScores=${JSON.stringify(pickedScores)}`,
        );
      }

      // U1: through the shipped serveQueue entry (maxCars=1), higher-leverage cars board before lower-leverage oldest car
      let u1Rows = lines.map((l) => ({ ...l }));
      const u1Rides: number[] = [];
      const u1Policy: LandTrainPolicy = {
        ...shipped,
        intake: { ...shipped.intake, workers: 1, idleSec: 0.01 },
        train: { ...shipped.train, maxCars: 1, minCars: 1, freshFirst },
      };
      await serveQueue(
        {
          queue: {
            read: () => u1Rows.map((l) => ({ ...l })),
            take: (prs: readonly number[]) => { u1Rows = u1Rows.filter((l) => !prs.includes(l.pr)); },
            requeue: (back: readonly QueueLine[]) => { u1Rows = [...back, ...u1Rows]; },
          },
          resolve: async (prs) => ({
            cars: prs.map((pr) => makeCar(pr, pr === oldestPr ? 10 : 100)),
            skipped: [],
          }),
          runTrain: async (train) => {
            const pr = train[0]!.pr;
            u1Rides.push(pr);
            return { ...emptyTrainResult(), status: 'done', landed: [{ pr, head: HEAD, train: 0, mergeSha: 'm' }], culprits: [], refused: [], sentBack: [] };
          },
          ledger: () => {},
          wait: async () => {},
          stop: () => u1Rides.length >= lines.length,
        } satisfies ServeDeps,
        u1Policy,
      );
      const u1Ok = u1Rides.length === lines.length && u1Rides[u1Rides.length - 1] === oldestPr;
      ctx.recorder.event('u1.serveQueue', { u1Rides, u1Ok });
      if (!u1Ok) {
        return simWorldFailure(
          `serveQueue placed lower-leverage oldest car #${oldestPr} ahead of higher-leverage cars`,
          `u1Rides=${JSON.stringify(u1Rides)}`,
        );
      }

      // E1: equal-leverage cars still honor oldest-car fairness after freshFirst newer cars
      let e1Rows = lines.map((l) => ({ ...l }));
      const e1Rides: number[] = [];
      await serveQueue(
        {
          queue: {
            read: () => e1Rows.map((l) => ({ ...l })),
            take: (prs: readonly number[]) => { e1Rows = e1Rows.filter((l) => !prs.includes(l.pr)); },
            requeue: (back: readonly QueueLine[]) => { e1Rows = [...back, ...e1Rows]; },
          },
          resolve: async (prs) => ({
            cars: prs.map((pr) => makeCar(pr, 10)),
            skipped: [],
          }),
          runTrain: async (train) => {
            const pr = train[0]!.pr;
            e1Rides.push(pr);
            return { ...emptyTrainResult(), status: 'done', landed: [{ pr, head: HEAD, train: 0, mergeSha: 'm' }], culprits: [], refused: [], sentBack: [] };
          },
          ledger: () => {},
          wait: async () => {},
          stop: () => e1Rides.length >= lines.length,
        } satisfies ServeDeps,
        u1Policy,
      );
      const e1Ok = e1Rides[freshFirst] === oldestPr;
      ctx.recorder.event('e1.equalLeverage', { e1Rides, freshFirst, e1Ok });
      if (!e1Ok) {
        return simWorldFailure(
          `equal-leverage oldest car #${oldestPr} did not keep fairness slot at index ${freshFirst}`,
          `e1Rides=${JSON.stringify(e1Rides)}`,
        );
      }

      return { ok: true };
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...originalScenarios,
  { ...originalScenarios[0]!, id: 'GOAL-LAND-REPAIR-64680-PROOF' },
];
