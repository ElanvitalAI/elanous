import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { MINUTE } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { runDoctorKit, runDoctorNode } from '../../../kit/bottleneck-doctor/node.js';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const scene = 'BOTTLENECK-DOCTOR-LIVENESS-TRUTH';
const at = Date.parse('2026-12-14T13:46:00Z');
const config = loadDoctor();

function seed(root: string, judgeAge: number) {
  const write = (relative: string, rows: unknown[], mtime = at) => {
    const path = join(root, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, rows.map(row => JSON.stringify(row) + '\n').join(''));
    utimesSync(path, new Date(mtime), new Date(mtime));
  };
  for (const [organ, receiver] of Object.entries(config.policy.receivers ?? {})) {
    const age = organ === 'JUDGE-BUTLER' ? judgeAge : organ === 'REVIEW-LOOP' ? 0.41 : 0;
    const tickAt = at - age * MINUTE;
    write(join('loop-agents', receiver.tick), [{ at: new Date(tickAt).toISOString() }], tickAt);
  }
  const ledger = stageLedgerPath(root, 'review');
  mkdirSync(dirname(ledger), { recursive: true });
  writeFileSync(ledger, '');
  const timestamp = new Date(at).toISOString();
  write('land-graph/ledger.jsonl', Array.from({ length: 22 }, (_, i) => ({
    at: timestamp, event: 'decision', action: 'refuse', pr: i + 1, cls: 'review-required',
  })));
  write('land-graph/train.jsonl', Array.from({ length: 43 }, (_, i) => ({
    at: timestamp, event: 'train.park-renew', pr: i + 1, head: 'abc',
    why: 'review hold (queued): review pending before boarding',
  })));
  write('loops/throughput-controller.jsonl', [{ at: timestamp, lands: 50, greens: 10 }]);
}

async function run(ctx: SimWorldScenarioContext, judgeAge: number, expected: Record<string, unknown>): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  seed(root, judgeAge);
  const facts = await observe(root, at, config, {
    idle: async () => ({ idleWithWork: [], stalledHolders: [] }),
    env: { ...process.env, LAND_TRAIN_QUEUE: '' },
  });
  const rank = await runDoctorKit('rank', { facts }, root);
  if (!rank.result) throw new Error('Doctor ranking is missing');
  const input = { vars: { stateRoot: root } };
  const judged = await runDoctorNode({
    nodeInput: { operation: 'judge' }, input, outputs: { observe: { facts }, rank: { result: rank.result } },
  });
  const act = await runDoctorNode({
    nodeInput: { operation: 'act' }, input, outputs: { observe: { facts }, judge: { ...judged, draft: judged.draft ?? null } },
  });
  const actual = {
    gap: facts.metrics.review_tick_gap_min, waiting: facts.metrics.review_waiting, held: facts.metrics.review_held_prs,
    trainWaiting: facts.metrics.review_train_waiting, health: facts.metrics.review_tick_health,
    cause: act.report?.cause, owner: judged.draft?.owner, deadline: judged.draft?.due_at,
  };
  ctx.recorder.event('doctor-liveness-truth', actual);
  return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true }
    : { ok: false, reason: 'Doctor readings or prescription differed', diff: JSON.stringify({ actual, expected }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: scene,
    title: 'A fresh review tick stays healthy while the doctor prescribes for the review hold',
    run: ctx => run(ctx, 0, { gap: 0.41, waiting: 0, held: 22, trainWaiting: 43, health: 0,
      cause: 'review-hold', owner: 'REVIEW-LOOP', deadline: '2026-12-14T14:16:00.000Z' }),
  },
  {
    id: `${scene}-STALLED`,
    title: 'A stopped judge tick takes priority over the review hold',
    run: ctx => run(ctx, 180, { gap: 0.41, waiting: 0, held: 22, trainWaiting: 43, health: 0,
      cause: 'organ_stalled:JUDGE-BUTLER', owner: 'JUDGE-BUTLER', deadline: '2026-12-14T14:16:00.000Z' }),
  },
];
