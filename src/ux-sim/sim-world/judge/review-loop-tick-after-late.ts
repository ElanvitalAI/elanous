// The production review recipe supplies the policy; only durations and command bodies are synthetic.
// Three separate wakes each follow a completed, over-budget predecessor. A failed late result
// must remain the result of the wake that consumes it, even though that wake starts new work.
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { liveMainThreadDeps, mainThreadRunBash, subThreadDir } from '../../../graph-runner/main-thread.js';
import { recipesFor } from '../../../graph-runner/runner/handler-call.js';
import { psProcessStartMs, START_TOLERANCE_MS } from '../../../harness/harness-stop.js';
import type { SimWorldScenario } from '../types.js';

const recipesPath = resolve(import.meta.dir, '../../../../graphs/triggers/recipes.yaml');
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export async function reviewTickScene(root: string, repair: boolean): Promise<string | null> {
  const recipes = recipesFor(recipesPath, readFileSync(recipesPath, 'utf8'));
  const recipe = recipes['review-loop-agent-tick'];
  if (!recipe || !('main_thread' in recipe) || !recipe.main_thread) return 'review recipe lacks main-thread protection';
  const policy = recipe.main_thread;
  const starts = join(root, 'starts');
  const graphId = basename(root);
  const nodeId = 'tick';
  const receipt = join(subThreadDir(root, graphId, nodeId), 'exit');
  const deps = { ...liveMainThreadDeps(psProcessStartMs, START_TOLERANCE_MS), pollMs: 10 };
  const run = (id: number) => mainThreadRunBash({ root, graphId, nodeId, runId: `wake-${id}`,
    spec: { budgetMs: 100, subTimeoutMs: 10_000, startNext: repair ? policy.start_next : false }, deps })(
    `printf '${id}\\n' >> "$STARTS"; sleep 0.35; printf 'result-${id}'; ${id === 2 ? 'exit 7' : 'exit 0'}`,
    { env: { ...process.env, STARTS: starts } });
  const waitFor = async (p: string) => {
    for (let i = 0; i < 500 && !existsSync(p); i++) await sleep(10);
    if (!existsSync(p)) throw new Error(`timed out waiting for ${p}`);
  };
  const first = await run(1);
  await waitFor(receipt);
  const second = await run(2);
  // With the repair disabled wake 2 only consumes wake 1. Do not wait for a nonexistent receipt.
  if (!repair || !policy.start_next) {
    const observed = readFileSync(starts, 'utf8').trim().split('\n');
    return `tick starts after wake 2: ${JSON.stringify(observed)} (expected ["1","2"])`;
  }
  await waitFor(receipt);
  const third = await run(3);
  await waitFor(receipt); // leave no running process behind
  const observed = readFileSync(starts, 'utf8').trim().split('\n');
  if (JSON.stringify(observed) !== JSON.stringify(['1', '2', '3'])) return `tick starts: ${JSON.stringify(observed)}`;
  if (!first.stdout.includes('offloaded') || second.stdout !== 'result-1' || second.exitCode !== 0 ||
      third.stdout !== 'result-2' || third.exitCode !== 7)
    return `wake results: ${JSON.stringify([first, second, third])}`;
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-TICK-STARTS-AFTER-LATE-RESULT',
  title: 'Every review wake starts work after a late result, including a failed result',
  async run(ctx) {
    const diff = await reviewTickScene(ctx.universeRoot, true);
    return diff ? { ok: false, diff } : { ok: true };
  },
}];
