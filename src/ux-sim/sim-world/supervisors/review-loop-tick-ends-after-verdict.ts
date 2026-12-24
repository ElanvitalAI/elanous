// A completed offloaded predecessor must not consume the next review wake without starting its work.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveMainThreadDeps, mainThreadRunBash, subThreadDir } from '../../../graph-runner/main-thread.js';
import { recipesFor } from '../../../graph-runner/runner/handler-call.js';
import { psProcessStartMs, START_TOLERANCE_MS } from '../../../harness/harness-stop.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-LOOP-TICK-ENDS-AFTER-VERDICT',
  title: 'A completed offloaded review tick does not consume the next wake',
  async run(ctx) {
    const path = join(process.cwd(), 'graphs/triggers/review-loop-agent.yaml');
    const recipe = recipesFor(path, readFileSync(join(process.cwd(), 'graphs/triggers/recipes.yaml'), 'utf8'))['review-loop-agent-tick'];
    const main = recipe && 'main_thread' in recipe ? recipe.main_thread : undefined;
    if (!main || main.budget_ms !== 90000 || main.sub_timeout_ms !== 600000)
      return { ok: false, diff: `unexpected production budget: ${JSON.stringify(main)}` };
    const root = ctx.universeRoot;
    const graph = 'sim-loop';
    const node = 'sim-node';
    const dir = subThreadDir(root, graph, node);
    const deps = { ...liveMainThreadDeps(psProcessStartMs, START_TOLERANCE_MS), pollMs: 20 };
    const run = (runId: string, command: string) => mainThreadRunBash({ root, graphId: graph, nodeId: node, runId,
      spec: { budgetMs: 100, subTimeoutMs: 10000, startNext: main.start_next }, deps })(command, {});
    const marker = join(root, 'next-wake');
    let pid: number | undefined;
    try {
      const first = await run('first', 'sleep 0.5; printf "verdict"');
      if (JSON.parse(first.stdout).mainThread?.verdict !== 'offloaded') return { ok: false, diff: 'first tick did not offload' };
      pid = (JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as { pid: number }).pid;
      const deadline = Date.now() + 5000;
      while (!existsSync(join(dir, 'exit')) && Date.now() < deadline) await Bun.sleep(20);
      if (!existsSync(join(dir, 'exit'))) return { ok: false, diff: 'predecessor did not finish' };
      const next = await run('next', `printf started > '${marker}'; exit 3`);
      const until = Date.now() + 5000;
      while (!existsSync(marker) && Date.now() < until) await Bun.sleep(20);
      if (!existsSync(marker)) return { ok: false, diff: 'next wake consumed the late result without starting work' };
      if (next.stdout !== 'verdict' || next.exitCode !== 0 || readFileSync(marker, 'utf8') !== 'started')
        return { ok: false, diff: 'late result or new work was lost' };
      while (!existsSync(join(dir, 'exit')) && Date.now() < until) await Bun.sleep(20);
      const failure = await run('third', 'true');
      if (failure.exitCode !== 3) return { ok: false, diff: `failed next work was reported as ${failure.exitCode}` };
      ctx.recorder.event('completed-offload-next-wake', { first: 'offloaded', next: 'started', failure: failure.exitCode });
      return { ok: true };
    } finally {
      if (existsSync(join(dir, 'meta.json'))) {
        const active = (JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as { pid: number }).pid;
        try { process.kill(-active, 'SIGKILL'); } catch { /* already exited */ }
      }
      if (pid) { try { process.kill(-pid, 'SIGKILL'); } catch { /* already exited */ } }
    }
  },
}];
