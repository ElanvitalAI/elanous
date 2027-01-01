// Synthetic PR snapshots and receipts enter the production review body; only reviewer selection and process starts are fake.
import { deepStrictEqual } from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { writeRoster } from '../../../kit/work-pull/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { createReviewLoopBody, liveReviewLoopDeps, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import type { SimWorldScenario } from '../types.js';

async function planned(root: string, ageMin: number, maxPerTick: number): Promise<number> {
  const now = new Date('2026-12-23T00:00:00Z');
  const card = loadCard('review-loop');
  const greenDir = join(root, 'green');
  const live = liveReviewLoopDeps({ stateRoot: root, card }, { greenDir, resolveRepo: () => ({ root, slug: null }) });
  const prs = Array.from({ length: 30 }, (_, i) => {
    const number = i + 1, head = number.toString(16).padStart(4, '0').padEnd(40, '0');
    writePregateReceipt(join(greenDir, `${number}-${head.slice(0, 12)}-sim`), { pr: number, head, status: 'GATES_PASS_REVIEW_REQUIRED' });
    return { number, headRefOid: head, isDraft: false, state: 'OPEN', body: `칸: GREEN-CELL-${number}`, files: [] };
  });
  const file = snapshotPath(root, { slug: null });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ v: 1, slug: null, fetchedAt: now.getTime() - ageMin * 60_000, prs }));
  writeRoster(root, { version: '0.4.25', cells: ['GREEN-CELL-1'], by: 'OP', nowMs: now.getTime() });
  const deps: ReviewLoopDeps = {
    landRows: () => [], proactiveGreenWaits: live.proactiveGreenWaits,
    decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
    freeSlots: () => 20, result: () => null, alive: () => true, logTail: () => '', start: pr => ({ ok: true, token: String(pr), pid: pr }),
    release() {}, heartbeat() {}, stop: () => true, writeTriage: () => false, post: () => null,
  };
  const body = createReviewLoopBody({ stateRoot: root, card }, deps);
  return withPolicies({ ...card.policies, max_per_tick: maxPerTick }, async () => {
    const ctx = { now, card } as BodyCtx;
    return body.plan(await body.observe(ctx) as Observation, ctx).filter(a => a.action === 'review').length;
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-TICK-USES-ITS-ROOM',
  title: 'Fresh PR lists preserve green waits and each tick uses its allowed room',
  async run(ctx) {
    for (const [name, age, limit, expected] of [
      ['five-minutes', 5, 8, 8], ['sixteen-minutes', 16, 8, 0],
      ['phase-twelve', 0, 12, 12], ['lower-bound', 0, 0, 1], ['upper-bound', 0, 40, 16],
    ] as const) {
      const actual = await planned(join(ctx.universeRoot, name), age, limit);
      ctx.recorder.event('review-tick', { name, age, limit, actual, expected });
      deepStrictEqual(actual, expected, name);
    }
    return { ok: true };
  },
}];
