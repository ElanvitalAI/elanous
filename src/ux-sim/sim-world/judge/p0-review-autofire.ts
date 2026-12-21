import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { landTrainQueuePath } from '../../../land-graph/train/queue.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import type { SimWorldScenario } from '../types.js';

// Independent examples of paths the review loop must never inherit from its operator.
export const reviewPathProbes = [
  'LAND_TRAIN_QUEUE', 'LAND_TRAIN_QUEUE_LOCK', 'LAND_TRAIN_LOCK', 'LAND_TRAIN_KNOWHOW',
  'LAND_TRAIN_FUTURE_PATH', 'LAND_BATCH_RECEIPT', 'ELANOUS_PREGATE_GREEN_DIR',
  'ELANOUS_LAND_TRAIN_POLICY', 'ELANOUS_LAND_TRAIN_SITUATIONS',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'P0-REVIEW-AUTOFIRE',
  title: 'A GREEN P0 repair PR gets one review per head on the next tick',
  async run(ctx) {
    const leaked = reviewPathProbes.filter(key => process.env[key] !== undefined);
    const stateRoot = ctx.universeRoot;
    const queue = landTrainQueuePath(stateRoot);
    mkdirSync(dirname(queue), { recursive: true });
    const green = join(stateRoot, 'PREGATE-GREEN');
    const previous = process.env.ELANOUS_PREGATE_GREEN_DIR;
    process.env.ELANOUS_PREGATE_GREEN_DIR = green;
    try {
      const card = loadCard('review-loop');
      const memory = fileAgentMemory(stateRoot, card.id, card.supervisor);
      const live = liveReviewLoopDeps({ stateRoot, card });
      const policy = { ...loadReviewMixPolicy(), mix: { terra: 100, 'claude-acp': 0, 'gemini-acp': 0 } };
      const starts: string[] = [];
      const body = createReviewLoopBody({ stateRoot, card }, {
        landRows: () => null,
        landQueueP0: live.landQueueP0,
        p0GreenWaits: live.p0GreenWaits,
        decide: pr => decideReviewer({ pr, policy, signals: null }),
        freeSlots: () => 4, result: () => null, alive: () => true, logTail: () => '',
        start(pr, head, reviewer) {
          starts.push(`${pr}@${head}:${reviewer}`);
          return { ok: true, token: head, pid: 7000 + starts.length };
        },
        release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => false, post: () => null,
      });
      const first = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const fixed = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      const a = '45113@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:terra';
      const b = '45113@bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:terra';
      // Repoint the queue to a second receipt for the same head, then leave it stale across the fix.
      const steps = [
        [first, first, 'FAIL', 'one', []],
        [first, fixed, 'GATES_PASS_REVIEW_REQUIRED', 'other', []],
        [first, first, 'GATES_PASS_REVIEW_REQUIRED', 'one', [a]],
        [first, first, 'GATES_PASS_REVIEW_REQUIRED', 'two', [a]],
        [fixed, first, 'GATES_PASS_REVIEW_REQUIRED', 'two', [a]],
        [fixed, fixed, 'GATES_PASS_REVIEW_REQUIRED', 'three', [a, b]],
        [fixed, fixed, 'GATES_PASS_REVIEW_REQUIRED', 'three', [a, b]],
      ] as const;
      for (const [i, [head, receiptHead, status, lane, expected]] of steps.entries()) {
        const receipt = `45113-${receiptHead.slice(0, 12)}-${lane}.local`;
        writePregateReceipt(join(green, receipt), { pr: 45113, head: receiptHead, status });
        writeFileSync(queue, `45113|p0 green-intake head=${head.slice(0, 12)} receipt=${receipt}\n`);
        const now = new Date(Date.UTC(2027, 0, 4, 1, i));
        await tickAgent(card, body, { memory, post: () => null, beat: () => {}, llm: null }, now);
        ctx.recorder.event('review-loop:tick', { i, head, receipt, status, starts: [...starts] });
        if (JSON.stringify(starts) !== JSON.stringify(expected))
          return { ok: false, diff: `Tick ${i}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(starts)}` };
      }
      if (leaked.length) return {
        ok: false, diff: `Check graphs/policies/sim-operational-env.yaml strip list for leaked keys: ${leaked.join(', ')}`,
      };
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_PREGATE_GREEN_DIR;
      else process.env.ELANOUS_PREGATE_GREEN_DIR = previous;
    }
  },
}];
