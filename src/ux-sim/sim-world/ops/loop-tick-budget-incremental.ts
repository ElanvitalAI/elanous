import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadTickBudgetPolicy, readTickProgress, runBudgetedTick, tickLiveness, writeTickProgress } from '../../../kit/loop-tick-budget/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody } from '../../../loop-agent/v3/review-loop-kind.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const start = Date.parse('2027-01-04T01:00:00Z');

async function resume(root: string) {
  const file = join(root, 'progress.json');
  const policy = loadTickBudgetPolicy('review-loop');
  assert.equal(policy.budgetMs, 120_000);
  const items = Array.from({ length: 700 }, (_, i) => ({
    key: String(i), fingerprint: i < 20 ? 'changed' : 'old', rank: i === 19 ? 0 : i === 18 ? 1 : 2,
    since: new Date(start + i * 1000).toISOString(),
  })).reverse();
  writeTickProgress(file, {
    v: 1, tickId: 'seed', startedAt: new Date(start).toISOString(), heartbeatAt: new Date(start).toISOString(),
    done: Object.fromEntries(items.map(i => [i.key, 'old'])), cursor: null, processed: 0, dirty: 0, deferred: 0, deferredTicks: 0,
  });

  // Exit during item eight, without returning control to the runner's checkpoint logic.
  const worker = join(root, 'interrupt.ts');
  writeFileSync(worker, `
    import { runBudgetedTick } from ${JSON.stringify(join(import.meta.dir, '../../../kit/loop-tick-budget/index.ts'))};
    let now = ${start}, count = 0;
    await runBudgetedTick({ ...JSON.parse(await Bun.stdin.text()), tickId: 'first', now: () => now,
      work() { if (++count === 8) process.exit(137); now += 6000; } });
  `);
  const child = Bun.spawnSync([process.execPath, worker], { stdin: Buffer.from(JSON.stringify({ items, file, policy })) });
  assert.equal(child.exitCode, 137, child.stderr.toString());
  const saved = readTickProgress(file)!;
  assert.deepEqual([saved.dirty, saved.processed, saved.cursor, saved.heartbeatAt], [20, 7, '5', '2027-01-04T01:00:42.000Z']);
  assert.equal(tickLiveness(saved, start + 343_000, policy).alive, false);
  let now = start + 360_000;
  const ages: (number | null)[] = [];
  const result = await runBudgetedTick({ items, file, policy, tickId: 'second', now: () => now,
    work() {
      now += 6000;
      const beat = tickLiveness(readTickProgress(file), now, policy);
      ages.push(beat.alive ? beat.ageMs : null);
    },
  });
  assert.deepEqual(ages, Array(13).fill(6000));
  assert.deepEqual(result.processed, ['5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16', '17']);
  assert.equal(result.deferred, 0);
  assert.equal(Object.values(readTickProgress(file)!.done).filter(v => v === 'changed').length, 20);
  return { dirty: saved.dirty, saved: saved.processed, resumed: result.processed.length };
}

async function review(stateRoot: string) {
  const card = loadCard('review-loop');
  let now = start;
  const measured: number[] = [];
  const posts: string[] = [];
  const rows = [501, 502, 503, 504, 505].map((pr, i) => ({
    pr, head: String(pr).padStart(40, 'a'), at: new Date(start - (5 - i) * 60000).toISOString(),
    event: 'decision', cls: 'review-required',
  }));
  const body = createReviewLoopBody({ stateRoot, card }, {
    nowMs: () => now, landRows: () => rows, freeSlots: () => 0,
    identityKey(pr, head) { measured.push(pr); now += 52_500; return head; },
    sameIdentity: (_pr, a, b) => a === b,
    post(_key, to, line) { posts.push(`${to} ${line}`); return 1; },
    decide: pr => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {},
      claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
    result: () => null, alive: () => false, logTail: () => '', start: () => ({ ok: false, why: 'no slots' }),
    release() {}, heartbeat() {}, stop: () => false, writeTriage: () => false,
  });
  const tick = () => withPolicies(card.policies, async () => {
    const obs = await body.observe({ now: new Date(now), card } as BodyCtx);
    const p = readTickProgress(join(agentHome(stateRoot, card.id), 'tick-progress.json'))!;
    assert.equal(Date.parse(p.heartbeatAt), now);
    return [obs.kpi, p.processed, p.deferred, p.deferredTicks, posts.length];
  });
  assert.deepEqual(await tick(), [5, 2, 3, 1, 0]);
  assert.deepEqual(await tick(), [5, 2, 1, 2, 1]);
  assert.match(posts[0]!, /^COS \[review-loop · back-pressure\] dirty 3 · fit 2\/tick · left 1/);
  assert.deepEqual(await tick(), [5, 1, 0, 0, 1]);
  assert.deepEqual(await tick(), [5, 0, 0, 0, 1]);
  assert.deepEqual(measured, [501, 502, 503, 504, 505]);
  rows[2]!.head = 'b'.repeat(40);
  assert.deepEqual(await tick(), [5, 1, 0, 0, 1]);
  assert.deepEqual(measured, [501, 502, 503, 504, 505, 503]);
  return { measured, posts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-TICK-BUDGET-INCREMENTAL',
  title: 'Resume dirty review work within the tick budget and signal sustained backlog',
  async run(ctx) {
    try {
      ctx.recorder.event('checkpoint', await resume(ctx.universeRoot));
      ctx.recorder.event('review', await review(ctx.universeRoot));
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    }
  },
}];
