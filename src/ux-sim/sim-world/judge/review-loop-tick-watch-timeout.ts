// The real recipe sets the production cap; a scaled-down hung device exercises the same watchdog without a ten-minute sleep.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mainThreadRunBash, liveMainThreadDeps, subThreadDir, subThreadLedgerPath } from '../../../graph-runner/main-thread.js';
import { recipesFor } from '../../../graph-runner/runner/handler-call.js';
import { psProcessStartMs, START_TOLERANCE_MS } from '../../../harness/harness-stop.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-LOOP-TICK-WATCH-TIMEOUT',
  title: 'Review loop stalled tick is bounded and recorded',
  async run(ctx) {
    const path = join(process.cwd(), 'graphs/triggers/review-loop-agent.yaml');
    const recipe = recipesFor(path, readFileSync(join(process.cwd(), 'graphs/triggers/recipes.yaml'), 'utf8'))['review-loop-agent-tick'];
    const mainThread = recipe && 'main_thread' in recipe ? recipe.main_thread : undefined;
    if (mainThread?.sub_timeout_ms !== 600000 || mainThread.budget_ms !== 90000)
      return { ok: false, diff: `wrong review tick cap: ${JSON.stringify(mainThread)}` };
    const root = ctx.universeRoot;
    const graph = 'sim-loop';
    const node = 'sim-node';
    const deps = { ...liveMainThreadDeps(psProcessStartMs, START_TOLERANCE_MS), pollMs: 20 };
    const runner = (runId: string) => mainThreadRunBash({ root, graphId: graph, nodeId: node, runId,
      spec: { budgetMs: 100, subTimeoutMs: 1000 }, deps });
    await runner('stalled-run')('sleep 60', {});
    const dir = subThreadDir(root, graph, node);
    const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as { pid: number };
    try {
      const deadline = Date.now() + 5000;
      while ((!existsSync(join(dir, 'exit.timeout')) || psProcessStartMs(meta.pid) !== null) && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 20));
      if (!existsSync(join(dir, 'exit.timeout')) || psProcessStartMs(meta.pid) !== null)
        return { ok: false, diff: 'watchdog did not kill stalled tick without another tick' };
      let failed = false;
      try { await runner('next-run')('echo unexpected', {}); } catch { failed = true; }
      const rows = readFileSync(subThreadLedgerPath(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const stall = rows.find(row => row.verdict === 'sub-timeout');
      ctx.recorder.event('review-loop.watchdog', { failed, stall });
      if (!failed || stall?.graphId !== graph || stall.nodeId !== node || stall.sinceRunId !== 'stalled-run' || stall.ageMs < 1000)
        return { ok: false, diff: `missing timeout event: ${JSON.stringify(stall)}` };
      return { ok: true };
    } finally { try { process.kill(-meta.pid, 'SIGKILL'); } catch { /* already gone */ } }
  },
}];
