// STAGE-CAPACITY-TRAIN-COUNTS-LANDED — the scene (12-18 16:15 «train 1/31.6 · land 12/30»).
// U1: a synthetic train ledger at the real tick entry (stageCapacityTick → gatherReadings → foldStageTable): one train take in the
// hour while the doctor measured 12 lands/h (the single-PR land graph loads off the same queue) → the train stage reads 12, not 1.
// E1: a lumpy take (9 cars taken, 4 landed this hour) still counts the take · E2: lands unmeasured → the take alone · both
// unmeasured → unmeasured (never a guess).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = Date.parse('2026-12-18T07:15:00.000Z'); // 16:15 KST
const iso = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();

function ledger(root: string, takes: number[][], landed: number[]): void {
  const dir = join(root, 'land-graph'); mkdirSync(dir, { recursive: true });
  const rows = [{ at: iso(7 * 60), event: 'train.serve-start' }, // the tail covers the 6 h window
    ...takes.map((prs, i) => ({ at: iso(50 - i), event: 'train.take', prs })),
    ...landed.map((pr, i) => ({ at: iso(30 - i), event: 'train.landed', pr }))];
  writeFileSync(join(dir, 'train.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
}
const base = (landsPerHour: number | null) => ({ idleWithWork: 0, pregateWaiting: 2, pregateRoom: 3, landsPerHour, trainQueue: 20 });
const trainOf = (root: string, lands: number | null) => stageCapacityTick(root, NOW, 30, base(lands)).stages.find(s => s.id === 'train')?.value ?? null;
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff) });

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const r = (name: string) => { const d = join(ctx.universeRoot, name); mkdirSync(d, { recursive: true }); return d; };
  const u1 = r('u1'); ledger(u1, [[47906]], [47906]);
  const e1 = r('e1'); ledger(e1, [[1, 2, 3, 4, 5, 6, 7, 8, 9]], [1, 2, 3, 4]);
  const e2 = r('e2'); ledger(e2, [[47905, 47927]], []);
  const e3 = r('e3');
  const actual = { u1: trainOf(u1, 12), e1: trainOf(e1, 4), e2: trainOf(e2, null), e3: trainOf(e3, null) };
  const latest = JSON.parse(readFileSync(join(u1, 'stage-capacity', 'latest.json'), 'utf8')) as { stages: { id: string; value: number | null }[] };
  const persisted = { train: latest.stages.find(s => s.id === 'train')?.value, land: latest.stages.find(s => s.id === 'land')?.value };
  ctx.recorder.event('train-stage-counts-landed', { ...actual, persisted });
  if (persisted.train !== 12 || persisted.land !== 12) return fail('latest train and land values', persisted);
  const expected = { u1: 12, e1: 9, e2: 2, e3: null };
  return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : fail('train stage value', { actual, expected });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-STAGE-CAPACITY-TRAIN-COUNTS-LANDED-PROOF', title: 'STAGE-CAPACITY-TRAIN-COUNTS-LANDED: the train stage reads max(take/h, lands/h) at the real tick — never redder than the land after it', run },
];
