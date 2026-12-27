// STAGE-RATE-UNKNOWN — Unmeasured or zero-clamped conversion rates set dependent stage targets to null and list them in verdict.unmeasured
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

  // U1: 12-22 15:01 shape — train.take 102 PRs with 0 landed (clamped to 0.3) and no pregate samples (default 0.6)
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
  if (latest1.stages.find(s => s.id === 'land')?.target !== 50) {
    fails.push(`u1 land target expected 50, got ${latest1.stages.find(s => s.id === 'land')?.target}`);
  }
  for (const id of ['train', 'pregate', 'impl', 'hands', 'supply'] as const) {
    const row = latest1.stages.find(s => s.id === id);
    if (row?.target !== null) fails.push(`u1 ${id} target expected null, got ${row?.target}`);
    if (!latest1.verdict.unmeasured.includes(id)) fails.push(`u1 verdict.unmeasured missing ${id}`);
  }

  // U2: train_success (0.8) and review_pass (0.5) measured, hand_pr_cycle_h unmeasured → hands and supply null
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

  // U3: independently remove the closed-PR sample while keeping the other rates measured.
  // This isolates pr_lands from the unmeasured rates in U1.
  const u3 = join(ctx.universeRoot, 'u3');
  mkdirSync(u3, { recursive: true });
  writeTrainLedger(u3, [Array.from({ length: 10 }, (_, i) => 60000 + i)], Array.from({ length: 8 }, (_, i) => 60000 + i));
  writeReviewLedger(u3, 10, 5);
  writeGateDeskLedger(u3, 10, 6);
  stageCapacityTick(u3, NOW, 50, {
    idleWithWork: 0, pregateWaiting: 4, pregateRoom: 3, landsPerHour: 10, trainQueue: 20,
    output: {
      pulls: () => [{ number: 70001, created_at: iso(10) }],
      closed: () => [],
      git: () => null,
      commits: () => Array.from({ length: 8 }, (_, i) => ({ sha: `deadbeef${i}`, pr: 60000 + i })),
    },
  });
  const latest3 = JSON.parse(readFileSync(join(u3, 'stage-capacity', 'latest.json'), 'utf8')) as StageTable;
  if (latest3.rates.pr_lands.source !== 'default') fails.push(`u3 pr_lands expected source=default, got ${JSON.stringify(latest3.rates.pr_lands)}`);
  const impl3 = latest3.stages.find(s => s.id === 'impl')?.target;
  if (impl3 !== null) fails.push(`u3 impl target expected null, got ${impl3}`);
  if (!latest3.verdict.unmeasured.includes('impl')) fails.push(`u3 verdict.unmeasured expected impl, got ${JSON.stringify(latest3.verdict.unmeasured)}`);

  ctx.recorder.event('stage-rate-unknown', {
    u1Unmeasured: latest1.verdict.unmeasured,
    u2Unmeasured: latest2.verdict.unmeasured,
    u1Targets: Object.fromEntries(latest1.stages.map(s => [s.id, s.target])),
    u2Targets: Object.fromEntries(latest2.stages.map(s => [s.id, s.target])),
  });
  ctx.recorder.event('simkit.metric', { tasks: 2, completed: fails.length ? 0 : 2, hints: 0 });

  return fails.length ? simWorldFailure(fails.join(' · '), JSON.stringify(fails)) : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'STAGE-RATE-UNKNOWN',
    title: 'Unmeasured or zero-clamped conversion rates set dependent stage targets to null and list them in verdict.unmeasured',
    run,
  },
];
