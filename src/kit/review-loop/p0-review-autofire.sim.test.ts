// P0-REVIEW-AUTOFIRE: real GREEN receipt and train queue readers, synthetic review launch (no network/LLM).
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { landTrainQueuePath } from '../../land-graph/train/queue.js';
import { loadCard } from '../../loop-agent/card.js';
import { withPolicies } from '../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps, type ReviewLoopDeps } from '../../loop-agent/v3/review-loop-kind.js';
import { writePregateReceipt } from '../receipt/index.js';

const now = new Date('2027-01-04T01:00:00Z');
const headOf = (pr: number, gen: string) => `${pr.toString(16).padStart(8, '0')}${gen.repeat(16)}`;

test('P0 GREEN receipt starts one review next tick; same head never repeats and a new head starts one more', async () => {
  const root = mkdtempSync(join(tmpdir(), 'p0-review-autofire-'));
  const priorGreenDir = process.env.ELANOUS_PREGATE_GREEN_DIR;
  const greenDir = join(root, 'seat-state', 'RES', 'evidence', 'PREGATE-GREEN');
  process.env.ELANOUS_PREGATE_GREEN_DIR = greenDir;
  try {
    const pr = 51113;
    const card = loadCard('review-loop');
    const live = liveReviewLoopDeps({ stateRoot: root, card });
    const started: number[] = [];
    const deps: ReviewLoopDeps = {
      landRows: () => null,
      landQueueP0: live.landQueueP0,
      p0GreenWaits: live.p0GreenWaits,
      decide: n => ({ pr: n, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
      freeSlots: () => 4,
      result: () => null,
      alive: () => true,
      logTail: () => '',
      start: n => { started.push(n); return { ok: true, token: `t${n}`, pid: 7000 + started.length }; },
      release: () => {},
      heartbeat: () => {},
      stop: () => true,
      writeTriage: () => false,
      post: () => null,
    };
    const body = createReviewLoopBody({ stateRoot: root, card }, deps);
    const tick = () => withPolicies(card.policies, async () => {
      const ctx = { now, card } as BodyCtx;
      const obs = await body.observe(ctx) as Observation;
      for (const action of body.plan(obs, ctx)) await body.actions[action.action]!.run(action.target ?? '', { ...ctx, obs, by: 'test' });
    });
    const admit = (head: string, status = 'GATES_PASS_REVIEW_REQUIRED') => {
      const receipt = `${pr}-${head.slice(0, 12)}-minim5.local`;
      writePregateReceipt(join(greenDir, receipt), { pr, head, status });
      const queue = landTrainQueuePath(root);
      mkdirSync(dirname(queue), { recursive: true });
      writeFileSync(queue, `${pr}|p0 green-intake head=${head.slice(0, 12)} receipt=${receipt}\n`);
    };
    const first = headOf(pr, 'ab');
    admit(first, 'FAIL');
    await tick();
    expect(started).toEqual([]);
    admit(first);
    const receiptPath = join(greenDir, `${pr}-${first.slice(0, 12)}-minim5.local`, 'receipt.json');
    expect(live.p0GreenWaits?.()[0]?.since).toBe(new Date(statSync(receiptPath).mtimeMs).toISOString());
    await tick();
    expect(started).toEqual([pr]);
    // A second receipt is a distinct on-disk event for the same PR and head.
    const duplicate = `${pr}-${first.slice(0, 12)}-duplicate.local`;
    writePregateReceipt(join(greenDir, duplicate), { pr, head: first, status: 'GATES_PASS_REVIEW_REQUIRED' });
    expect(statSync(join(greenDir, duplicate, 'receipt.json')).isFile()).toBe(true);
    await tick();
    expect(started).toEqual([pr]);
    const second = headOf(pr, 'cd');
    admit(second);
    await tick();
    expect(started).toEqual([pr, pr]);
    await tick();
    expect(started).toEqual([pr, pr]);
  } finally {
    if (priorGreenDir === undefined) delete process.env.ELANOUS_PREGATE_GREEN_DIR;
    else process.env.ELANOUS_PREGATE_GREEN_DIR = priorGreenDir;
    rmSync(root, { recursive: true, force: true });
  }
});
