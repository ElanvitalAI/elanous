import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { changeUrgent, readUrgent, readyUrgent } from '../../../land-graph/train/urgent.js';
import { urgentHandBack } from '../../../land-graph/train/hand-back.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type ServeDeps } from '../../../land-graph/train/queue.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'URGENT-READY-MARK-CLEARED', title: 'An urgent review wait restarts readiness',
  async run(ctx) {
    const root = ctx.universeRoot, pr = 50504, head = 'a'.repeat(40), start = 1_000_000, minute = 60_000;
    let now = start, phase = 0, ticks = 0;
    let lines = [{ pr, note: `head=${head}` }];
    const events: string[] = [], marks: (number | undefined)[] = [];
    changeUrgent(root, { pr, head, by: 'sim', why: 'urgent', at: start });
    const base = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    const policy = { ...base, systemSharePct: 100, urgentFirst: { on: true, boardWithinMin: 10, compareMin: 30 }, intake: { ...base.intake, boardReviewClearedOnly: true } };
    const deps: ServeDeps = {
      queue: { read: () => lines, take: prs => { lines = lines.filter(line => !prs.includes(line.pr)); }, requeue: rows => { lines = [...rows, ...lines]; } },
      urgentList: () => readUrgent(root), urgentReady: (cars, at, observed) => readyUrgent(root, cars, at, observed),
      resolve: async prs => ({ cars: prs.map(p => ({ pr: p, head, files: ['a.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green', reviewRequired: true, reviewCleared: phase !== 1 })), skipped: [] }),
      reviewSettled: () => phase === 2,
      claimTake: () => [], runTrain: async () => emptyTrainResult(),
      ledger: e => { events.push(String(e.event)); }, now: () => now,
      wait: async () => {
        ticks++;
        marks.push(readUrgent(root)[0]?.readyAt);
        if (ticks === 1) phase = 1;
        else if (ticks === 2) { now = start + 11 * minute; phase = 2; }
      },
      stop: () => ticks >= 4,
    };
    await serveQueue(deps, policy);
    const ready = readUrgent(root)[0]?.readyAt;
    const ledger = join(root, 'land-graph', 'sim-train.jsonl');
    const nine = ready === undefined ? null : urgentHandBack(root, ledger, pr, head, ready, 10, start + 20 * minute);
    const ten = ready === undefined ? null : urgentHandBack(root, ledger, pr, head, ready, 10, start + 21 * minute);
    ctx.recorder.event('urgent.review-window', { marks, ready, events, nine, ten });
    assert.equal(marks[0], 1_000_000, 'initial ready time');
    assert.equal(marks[1], undefined, 'ready mark cleared during review');
    assert.equal(ready, 1_660_000, 'new ready time on release');
    assert.equal(marks[2], 1_660_000, 'release records the new ready time');
    assert.equal(marks[3], 1_660_000, 'repeated observation preserves the new ready time');
    assert.equal(nine, false, 'not handed back at nine minutes');
    assert.equal(ten, true, 'handed back at ten minutes');
    assert.ok(events.includes('train.parked') && events.includes('train.unpark'), 'review really parked and released');
    return { ok: true };
  },
}];
