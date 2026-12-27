import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import type { SimWorldScenario } from '../types.js';

const now = Date.parse('2026-12-18T22:59:00+09:00');
const at = new Date(now - 60_000).toISOString();

export function sampleTick(root: string, cards: number | null, submits: number, partialSnapshot = false, measuredLanding = false) {
  const ledger = (dir: string, file: string, rows: object[]) => {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, file), rows.map(row => JSON.stringify({ at, ...row })).join('\n') + '\n');
  };
  ledger('fed-state/snapshots', 'latest.json', [{ totals: { hands: { working: 10, idle: 0, holding: partialSnapshot ? undefined : 0, noPane: 0 } } }]);
  ledger('fed-state/snapshots', 'situation.json', [{ readyCells: partialSnapshot ? 100 : 30 }]);
  const prs = Array.from({ length: 10 }, (_, i) => i + 1);
  const trainAt = measuredLanding ? new Date(now - 2 * 60 * 60_000).toISOString() : at;
  ledger('land-graph', 'train.jsonl', [{ at: trainAt, event: 'train.take', prs }, ...prs.map(pr => ({ at: trainAt, event: 'train.landed', pr }))]);
  const gate = { kind: 'pregate-light', by: 'HAND-01' };
  ledger('gate-desk', 'events.jsonl', Array.from({ length: submits }, (_, key) => [
    { ...gate, key: String(key), ev: 'submitted' }, { ...gate, key: String(key), ev: 'done', rc: 0 },
  ]).flat().concat([{ ...gate, key: 'infra', by: 'land-graph-rehome', ev: 'submitted' }]));
  ledger('stage-ledger', 'review.jsonl', [
    ...Array.from({ length: 8 }, (_, i) => ({ subject: (i + 1) + '@head', meta: {
      state: 'result', reviewed: true, verdict: i < 4 ? 'fail' : 'pass', disposition: cards === null ? undefined : i < cards ? 'author-card' : 'clear',
    } })),
    { meta: { state: 'result', reviewed: false, disposition: 'author-card' } },
  ]);
  const output = measuredLanding ? {
    pulls: () => [], git: () => null,
    commits: () => Array.from({ length: 5 }, (_, i) => ({ sha: `commit-${i}` })),
    closed: () => Array.from({ length: 20 }, (_, i) => ({ closed_at: at, merged_at: i < 17 ? at : null })),
  } : undefined;
  stageCapacityTick(root, now, 8, { idleWithWork: 0, pregateWaiting: 0, pregateRoom: 2, landsPerHour: 5, trainQueue: 0, output });
  return JSON.parse(readFileSync(join(root, 'stage-capacity', 'desired.jsonl'), 'utf8')) as ReturnType<typeof stageCapacityTick>;
}

function sample(root: string, cards: number, submits: number) {
  sampleTick(root, cards, submits, false, true);
  const table = JSON.parse(readFileSync(join(root, 'stage-capacity', 'latest.json'), 'utf8')) as ReturnType<typeof stageCapacityTick>;
  const hands = table.stages.find(s => s.id === 'hands')!;
  const request = table.requests.find(q => q.stage === 'hands');
  return { target: hands.target, demand: table.aux.hands_demand, failure: table.aux.review_failure_rate,
    rework: table.aux.review_rework_rate, output: table.aux.hand_submits_per_hour, below: hands.below,
    request: request ? [request.to, request.kind, request.why.endsWith('살아 있는 손 10 < 손 목표 12')] : null };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-STAGE-CAPACITY-HANDS-TARGET-2259-PROOF',
  title: 'Staffing tracks failed author reviews and measured output within one expansion step',
  async run(ctx) {
    // 8 lands/h, 17 of 20 ended PRs landed, lossless train and gate.
    // 60 submits / (10 hands × 6 h) = 1 per hand-hour.
    const actual = [sample(join(ctx.universeRoot, 'clear'), 0, 60), sample(join(ctx.universeRoot, 'partial'), 2, 60),
      sample(join(ctx.universeRoot, 'slow'), 2, 30)];
    const expected = [
      { target: 10, demand: 10, failure: 0.5, rework: 0, output: 1, below: false, request: null },
      { target: 12, demand: 14, failure: 0.5, rework: 0.25, output: 1, below: false, request: ['GUARDIAN', 'resource', true] },
      { target: 12, demand: 27, failure: 0.5, rework: 0.25, output: 0.5, below: false, request: ['GUARDIAN', 'resource', true] },
    ];
    ctx.recorder.event('hands-target', { actual, expected });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true }
      : { ok: false, reason: 'persisted hands demand, target or resource request', diff: JSON.stringify({ actual, expected }) };
  },
}];
