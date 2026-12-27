// PROMISE-KEPT-STAGE-RATE-UNKNOWN — The code does what STAGE-RATE-UNKNOWN promised
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StageTable } from '../../../kit/stage-capacity/index.js';
import { stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const NOW = Date.parse('2026-12-22T06:01:00.000Z'); // 15:01 KST
const iso = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();

function writeTrainLedger(root: string, takes: number[][], landed: number[]): void {
  const dir = join(root, 'land-graph');
  mkdirSync(dir, { recursive: true });
  const rows = [
    { at: iso(7 * 60), event: 'train.serve-start' },
    ...takes.map((prs, i) => ({ at: iso(50 - (i % 30)), event: 'train.take', prs })),
    ...landed.map((pr, i) => ({ at: iso(30 - (i % 20)), event: 'train.landed', pr })),
  ];
  writeFileSync(join(dir, 'train.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
}

function writeReviewLedger(root: string, total: number, passed: number): void {
  const dir = join(root, 'stage-ledger');
  mkdirSync(dir, { recursive: true });
  const rows = [
    { at: iso(7 * 60), subject: '0@h0', meta: { state: 'requested' } },
    ...Array.from({ length: total }, (_, i) => ({
      at: iso(40 - (i % 20)),
      subject: `${i + 1}@h1`,
      meta: { state: 'result', verdict: i < passed ? 'pass' : 'fail', disposition: 'author-card' },
    })),
  ];
  writeFileSync(join(dir, 'review.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
}

function writeGateDeskLedger(root: string, done: number, green: number): void {
  const dir = join(root, 'gate-desk');
  mkdirSync(dir, { recursive: true });
  const rows = [
    { at: iso(7 * 60), kind: 'pregate-light', ev: 'submitted', key: 'k0' },
    ...Array.from({ length: done }, (_, i) => ({
      at: iso(30 - (i % 20)),
      kind: 'pregate-light',
      ev: 'done',
      key: `k${i + 1}`,
      rc: i < green ? 0 : 1,
    })),
  ];
  writeFileSync(join(dir, 'events.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fails: string[] = [];

  // C1 / U1: Pinned STAGE-RATE-UNKNOWN case — latest.json has null targets for impl and pregate and lists both in verdict.unmeasured
  const u1 = join(ctx.universeRoot, 'u1');
  mkdirSync(u1, { recursive: true });
  writeTrainLedger(u1, [Array.from({ length: 102 }, (_, i) => 50000 + i)], []);
  writeReviewLedger(u1, 28, 15);
  stageCapacityTick(u1, NOW, 50, { idleWithWork: 0, pregateWaiting: 2, pregateRoom: 3, landsPerHour: 10, trainQueue: 20 });
  const latest1 = JSON.parse(readFileSync(join(u1, 'stage-capacity', 'latest.json'), 'utf8')) as StageTable;

  if (latest1.rates.train_success.raw !== 0 || !latest1.rates.train_success.clamped) {
    fails.push(`u1 train_success expected raw=0 clamped=true, got ${JSON.stringify(latest1.rates.train_success)}`);
  }
  if (latest1.rates.pregate_green.source !== 'default') {
    fails.push(`u1 pregate_green expected source=default, got ${JSON.stringify(latest1.rates.pregate_green)}`);
  }
  if (latest1.rates.pr_lands.source !== 'default') {
    fails.push(`u1 pr_lands expected source=default, got ${JSON.stringify(latest1.rates.pr_lands)}`);
  }
  if (latest1.stages.find(s => s.id === 'land')?.target !== 50) {
    fails.push(`u1 land target expected 50, got ${latest1.stages.find(s => s.id === 'land')?.target}`);
  }
  for (const id of ['train', 'pregate', 'impl', 'hands', 'supply'] as const) {
    const row = latest1.stages.find(s => s.id === id);
    if (row?.target !== null) fails.push(`u1 ${id} target expected null, got ${row?.target}`);
    if (!latest1.verdict.unmeasured.includes(id)) fails.push(`u1 verdict.unmeasured missing ${id}`);
  }

  // C1 (zero-clamped pr_lands & pregate_green with non-null measured values): still target=null and in verdict.unmeasured
  const clamped = join(ctx.universeRoot, 'clamped');
  mkdirSync(clamped, { recursive: true });
  writeTrainLedger(clamped, [Array.from({ length: 5 }, (_, i) => 70000 + i)], Array.from({ length: 4 }, (_, i) => 70000 + i));
  writeReviewLedger(clamped, 10, 5);
  writeGateDeskLedger(clamped, 10, 0);
  stageCapacityTick(clamped, NOW, 50, {
    idleWithWork: 0,
    pregateWaiting: 2,
    pregateRoom: 3,
    landsPerHour: 10,
    trainQueue: 20,
    output: {
      pulls: () => Array.from({ length: 5 }, (_, i) => ({ number: 71000 + i, created_at: iso(10 + i) })),
      closed: () => Array.from({ length: 10 }, (_, i) => ({ closed_at: iso(10 + i), merged_at: null })),
      git: () => null,
      commits: () => Array.from({ length: 4 }, (_, i) => ({ sha: `cafebabe${i}`, pr: 70000 + i })),
    },
  });
  const latestClamped = JSON.parse(readFileSync(join(clamped, 'stage-capacity', 'latest.json'), 'utf8')) as StageTable;
  if (latestClamped.rates.pr_lands.raw !== 0 || !latestClamped.rates.pr_lands.clamped) {
    fails.push(`clamped pr_lands expected raw=0 clamped=true, got ${JSON.stringify(latestClamped.rates.pr_lands)}`);
  }
  if (latestClamped.rates.pregate_green.raw !== 0 || !latestClamped.rates.pregate_green.clamped) {
    fails.push(`clamped pregate_green expected raw=0 clamped=true, got ${JSON.stringify(latestClamped.rates.pregate_green)}`);
  }
  for (const id of ['impl', 'pregate'] as const) {
    const row = latestClamped.stages.find(s => s.id === id);
    if (row?.value === null) fails.push(`clamped ${id} value expected non-null`);
    if (row?.target !== null) fails.push(`clamped ${id} target expected null, got ${row?.target}`);
    if (!latestClamped.verdict.unmeasured.includes(id)) fails.push(`clamped verdict.unmeasured missing ${id}`);
  }

  // E1: Everything ops/STAGE-RATE-UNKNOWN checks today still holds
  const u2 = join(ctx.universeRoot, 'u2');
  mkdirSync(u2, { recursive: true });
  writeTrainLedger(u2, [Array.from({ length: 10 }, (_, i) => 60000 + i)], Array.from({ length: 8 }, (_, i) => 60000 + i));
  writeReviewLedger(u2, 10, 5);
  writeGateDeskLedger(u2, 10, 6);
  stageCapacityTick(u2, NOW, 50, {
    idleWithWork: 0,
    pregateWaiting: 4,
    pregateRoom: 3,
    landsPerHour: 10,
    trainQueue: 20,
    output: {
      pulls: () => [{ number: 70001, created_at: iso(10) }],
      closed: () => Array.from({ length: 20 }, (_, i) => ({ closed_at: iso(10 + i), merged_at: i < 17 ? iso(10 + i) : null })),
      git: () => null,
      commits: () => Array.from({ length: 8 }, (_, i) => ({ sha: `deadbeef${i}`, pr: 60000 + i })),
    },
  });
  const latest2 = JSON.parse(readFileSync(join(u2, 'stage-capacity', 'latest.json'), 'utf8')) as StageTable;

  const expectedNumeric: Record<string, number> = { land: 50, train: 62.5, review: 100, pregate: 100, impl: 58.8 };
  for (const [id, expected] of Object.entries(expectedNumeric)) {
    const actual = latest2.stages.find(s => s.id === id)?.target;
    if (actual !== expected) fails.push(`u2 ${id} target expected ${expected}, got ${actual}`);
    if (latest2.verdict.unmeasured.includes(id as typeof latest2.verdict.unmeasured[number])) {
      fails.push(`u2 verdict.unmeasured should not include ${id}`);
    }
  }
  for (const id of ['hands', 'supply'] as const) {
    const row = latest2.stages.find(s => s.id === id);
    if (row?.target !== null) fails.push(`u2 ${id} target expected null, got ${row?.target}`);
    if (!latest2.verdict.unmeasured.includes(id)) fails.push(`u2 verdict.unmeasured missing ${id}`);
  }

  ctx.recorder.event('promise-kept-stage-rate-unknown', {
    u1Unmeasured: latest1.verdict.unmeasured,
    clampedUnmeasured: latestClamped.verdict.unmeasured,
    u2Unmeasured: latest2.verdict.unmeasured,
  });
  ctx.recorder.event('simkit.metric', { tasks: 3, completed: fails.length ? 0 : 3, hints: 0 });

  return fails.length ? simWorldFailure(fails.join(' · '), JSON.stringify(fails)) : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-STAGE-RATE-UNKNOWN',
    title: 'The code does what STAGE-RATE-UNKNOWN promised',
    run,
  },
];
