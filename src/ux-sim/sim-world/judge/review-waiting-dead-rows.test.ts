import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './REVIEW-WAITING-BASELINE.js';
import { writeSimKitScene } from '../../simkit/scaffold.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { classifyReviewRetry, type ReviewLoopPolicy } from '../../../kit/review-loop/index.js';

test('temporary ledger reproduces the baseline and classifies its rows', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'review-waiting-scene-'));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([{ kind: 'review-waiting.baseline', data: { waiting: 3, classes: [false, false, true], active: 2, dead: 1 } }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('temporary scaffold executes the green scene on both sim engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-waiting-pack-'));
  try {
    const packRoot = join(root, 'worlds');
    writeSimKitScene('judge/REVIEW-WAITING-BASELINE', { repoRoot: root, packRoot, cell: 'REVIEW-WAITING-KPI-DEAD-ROWS-1', title: 'Temporary-ledger reproduction records the original inflated review-waiting count' });
    const pack = join(packRoot, 'packs/judge/review-waiting-baseline.yaml');
    writeFileSync(pack, readFileSync(pack, 'utf8').replace('judge/review-waiting-baseline.ts', 'judge/REVIEW-WAITING-BASELINE.ts'));
    const expectFile = join(packRoot, 'expect/judge/review-waiting-baseline.json');
    writeFileSync(expectFile, JSON.stringify({ schema: 1, entries: { 'judge/REVIEW-WAITING-BASELINE': { expect: 'green', greenSince: '2026-12-08', reason: 'temporary ledger classifies the retry boundary' } } }));
    const { rows } = await runSimWorldPackInProcess({ world: 'judge', seed: 1, engine: 'both', only: 'REVIEW-WAITING-BASELINE', runDir: join(root, 'run'), packRoot, expectFile, expectBaseFile: null });
    expect(rows.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const policy: ReviewLoopPolicy = { overloadStreakMax: 2, overloadCoolMin: 30, noResultMin: 15, retryMax: 1, retryExpireMin: 60, sameHeadRunMax: 3, reviewWaitingMax: 0, trainRequestMaxAgeMin: 720 };
const now = new Date('2026-12-08T12:00:00.000Z');
const failedAt = '2026-12-08T11:59:00.000Z';

test('retry classification includes the retry_max boundary and separates exhausted rows', () => {
  expect(classifyReviewRetry(0, undefined, undefined, now, policy)).toEqual({ exhausted: false, resetReason: null });
  expect(classifyReviewRetry(1, failedAt, undefined, now, policy)).toEqual({ exhausted: false, resetReason: null });
  expect(classifyReviewRetry(2, failedAt, undefined, now, policy)).toEqual({ exhausted: true, resetReason: null });
  expect(classifyReviewRetry(9, failedAt, undefined, now, policy)).toEqual({ exhausted: true, resetReason: null });
});

test('retry reset policy keeps legacy, newer train asks and expiry active', () => {
  expect(classifyReviewRetry(2, undefined, undefined, now, policy)).toEqual({ exhausted: false, resetReason: 'legacy-counter' });
  expect(classifyReviewRetry(2, failedAt, '2026-12-08T11:59:30.000Z', now, policy)).toEqual({ exhausted: false, resetReason: 'train-reask' });
  expect(classifyReviewRetry(2, '2026-12-08T11:00:00.000Z', undefined, now, policy)).toEqual({ exhausted: false, resetReason: 'expired' });
});
