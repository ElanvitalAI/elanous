import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { world } from './canary-doors.js';
import { changeUrgent, readUrgent, readyUrgent } from '../../../land-graph/train/urgent.js';
import { systemTakes, trainPolicyReader } from '../../../land-graph/train/live.js';
import { urgentHandedBack } from '../../../land-graph/train/hand-back.js';
import { liveClaimTake } from '../../../cli/land-train-cli.js';
import { pickTrain, type ServeDeps } from '../../../land-graph/train/queue.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'URGENT-NOT-BOARDED-GOES-TO-HAND', title: 'An urgent head that did not board goes to the hand', async run(ctx) {
  const first = 50504, riding = 50601, waiting = 50602, minute = 60_000, start = Date.now(); // not-policy: synthetic PRs and clock
  let now = start, reviewCleared = false;
  const w = await world(ctx.universeRoot, '100', { [riding]: 'docs/riding.md', [waiting]: 'docs/waiting.md' });
  w.setNow('system_share_pct', 100); w.setNow('urgent_first.on', 1);
  const firstHead = w.heads.get(first)!, ridingHead = w.heads.get(riding)!, waitingHead = w.heads.get(waiting)!;
  for (const [pr, head] of [[first, firstHead], [riding, ridingHead], [waiting, waitingHead]] as const) changeUrgent(w.paths.stateRoot, { pr, head, by: 'sim', why: 'urgent', at: now });
  const entries = [{ pr: first, head: firstHead }, { pr: riding, head: ridingHead }];
  const queue = { read: () => entries.map(car => ({ pr: car.pr, note: `head=${car.head}` })), take() {}, requeue() {} };
  const deps = { queue, now: () => now, urgentList: () => readUrgent(w.paths.stateRoot), urgentReady: (cars: typeof entries, at: number, observed?: readonly number[]) => readyUrgent(w.paths.stateRoot, cars, at, observed),
    resolve: async () => ({ cars: entries.map(car => ({ ...car, files: [`${car.pr}.md`], changedLines: 1, priorRefusals: 0, receipt: 'green', ...(car.pr === first ? { reviewRequired: true, reviewCleared } : {}) })), skipped: [] }),
    runTrain: async () => emptyTrainResult(), ledger() {}, wait: async () => {} } as unknown as ServeDeps;
  const policy = trainPolicyReader(w.paths.stateRoot)(); policy.intake.boardReviewClearedOnly = true; policy.intake.window = 1;
  const pick = () => pickTrain(deps, policy, new Set(), new Set(), () => {}, undefined, undefined, false, undefined, () => []);
  await pick();
  const reviewNine = systemTakes(w.paths, first, firstHead, { ledgerFile: w.paths.ledgerFile, now: start + 9 * minute, holds: () => true });
  const reviewTen = systemTakes(w.paths, first, firstHead, { ledgerFile: w.paths.ledgerFile, now: start + 10 * minute, holds: () => true });
  now = start + 20 * minute; await pick();
  const duringReview = systemTakes(w.paths, first, firstHead, { ledgerFile: w.paths.ledgerFile, now, holds: () => true });
  reviewCleared = true; policy.intake.window = 24; entries.push({ pr: waiting, head: waitingHead }); await pick();
  mkdirSync(dirname(w.paths.ledgerFile), { recursive: true });
  appendFileSync(w.paths.ledgerFile, `${JSON.stringify({ at: new Date(now).toISOString(), event: 'train.take', prs: [riding] })}\n`);
  const ask = (pr: number, head: string, after: number) => systemTakes(w.paths, pr, head, { ledgerFile: w.paths.ledgerFile, now: start + 20 * minute + after * minute, holds: () => true });
  const nine = ask(waiting, waitingHead, 9), ten = ask(waiting, waitingHead, 10), inTrain = ask(riding, ridingHead, 30);
  const again = systemTakes(w.paths, first, firstHead), saved = urgentHandedBack(w.paths.stateRoot, first, firstHead);
  const claimed = liveClaimTake(w.paths.stateRoot)([{ pr: first, head: firstHead } as never], () => {});
  appendFileSync(w.paths.ledgerFile, `${JSON.stringify({ at: new Date(start + 51 * minute).toISOString(), event: 'train.serve-done', cars: [riding] })}\n`);
  const afterTrain = ask(riding, ridingHead, 31);
  const got = { reviewNine, reviewTen, duringReview, nine, ten, inTrain, again, saved, claimed: claimed.length, afterTrain };
  ctx.recorder.event('land.urgent-hand-back', got);
  return !reviewNine && /handed-back/.test(reviewTen) && /handed-back/.test(duringReview) && !nine && /handed-back/.test(ten) && !inTrain && /handed-back/.test(again) && saved && !claimed.length && /handed-back/.test(afterTrain)
    ? { ok: true } : { ok: false, reason: 'urgent hand-back did not respect the clock or train', diff: JSON.stringify(got) };
} }];
