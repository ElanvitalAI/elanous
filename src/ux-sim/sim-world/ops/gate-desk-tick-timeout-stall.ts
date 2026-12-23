// Gate-desk budget and timeout recovery through the shipped recipe, main-thread runner, and trigger scheduler.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { recipesFor } from '../../../graph-runner/runner/handler-call.js';
import { mainThreadRunBash, subThreadDir, subThreadLedgerPath, liveMainThreadDeps } from '../../../graph-runner/main-thread.js';
import { psProcessStartMs, START_TOLERANCE_MS } from '../../../harness/harness-stop.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-DESK-TICK-TIMEOUT-STALL',
  title: 'Gate desk ticks release the scheduler within 30 seconds and recover after timeout',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = resolve(import.meta.dir, '../../../..');
    const recipes = recipesFor(join(repo, 'graphs/triggers/gate-desk.yaml'), readFileSync(join(repo, 'graphs/triggers/recipes.yaml'), 'utf8'));
    const agentRecipe = recipes['gate-desk-agent-tick'];
    const dispatchRecipe = recipes['gate-desk-dispatch'];
    const agent = agentRecipe && 'main_thread' in agentRecipe ? agentRecipe.main_thread : undefined;
    const dispatch = dispatchRecipe && 'main_thread' in dispatchRecipe ? dispatchRecipe.main_thread : undefined;
    const policyOk = [agent?.budget_ms, agent?.sub_timeout_ms, dispatch?.budget_ms, dispatch?.sub_timeout_ms].join(',') === '30000,120000,30000,120000';
    ctx.recorder.event('gate-desk.policy', { agent, dispatch, policyOk });
    if (!policyOk || !agent) return { ok: false, reason: 'gate-desk recipe budget or cap differs from 30s/120s', diff: JSON.stringify({ agent, dispatch }) };

    // A fake clock advances 10 s per poll, while a real sleeping command exercises the production offload path.
    // The fake timeout marker is the watchdog device's receipt, equivalent to its 120 s kill without wall-clock waiting.
    let clock = Date.parse('2026-12-07T00:00:00Z');
    const deps = { ...liveMainThreadDeps(psProcessStartMs, START_TOLERANCE_MS), now: () => (clock += 10_000), pollMs: 10 };
    const deskGraphId = 'gate-desk-agent';
    const deskNodeId = 'tick';
    const run = (id: string) => mainThreadRunBash({ root, graphId: deskGraphId, nodeId: deskNodeId, runId: id,
      spec: { budgetMs: agent.budget_ms, subTimeoutMs: agent.sub_timeout_ms }, deps });
    const wall = Date.now();
    const first = await run('slow')('sleep 5; echo late', {});
    const elapsedMs = Date.now() - wall;
    const offloaded = JSON.parse(first.stdout) as { outcome: string; mainThread: { verdict: string; budgetMs: number } };
    const subDir = subThreadDir(root, deskGraphId, deskNodeId);
    const meta = JSON.parse(readFileSync(join(subDir, 'meta.json'), 'utf8')) as { pid: number };
    const budgetOk = elapsedMs < 2_000 && offloaded.outcome === 'offloaded' && offloaded.mainThread.verdict === 'offloaded'
      && offloaded.mainThread.budgetMs === 30_000;
    ctx.recorder.event('gate-desk.budget', { elapsedMs, offloaded, budgetOk });
    try {
      writeFileSync(join(subDir, 'exit.timeout'), 'timeout');
      let timedOut = false;
      try { await run('after-timeout')('echo MUST-NOT-RUN', {}); }
      catch (error) { timedOut = String(error).includes('120000 ms'); }
      const ledger = readFileSync(subThreadLedgerPath(root), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { verdict: string });
      const timeoutOk = timedOut && ledger.some(row => row.verdict === 'sub-timeout');
      ctx.recorder.event('gate-desk.timeout', { timedOut, verdicts: ledger.map(row => row.verdict), timeoutOk });

      // A separate assignment trigger is due immediately after the desk's timeout. The production scheduler must launch it.
      const install = join(root, 'install');
      mkdirSync(join(install, 'graphs/triggers'), { recursive: true });
      writeFileSync(join(install, 'graphs/triggers/assignment.yaml'), 'graph_id: assignment\n');
      const stateRoot = join(root, 'state');
      const db = openTriggerRegistry(stateRoot);
      const now = Date.parse('2026-12-07T00:01:00Z');
      const graphId = 'assignment';
      const decl: TriggerDecl = { graphId, file: 'graphs/triggers/assignment.yaml', owner: 'SIM-OWNER', cron: '* * * * *', timeZone: 'UTC',
        goal: { kind: 'file-mtime', path: '{stateRoot}/goals/assignment.json' }, goalDeadlineMin: 5, maxAttempts: 2, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30 };
      const launched: string[] = [];
      try {
        registerTrigger(db, decl, { now: new Date(now - 60_000), packageRoot: install });
        const tickDeps: TriggerTickDeps = { now: () => new Date(now), vars: { stateRoot, seatState: join(root, 'seat') },
          runGraph: async () => { throw new Error('assignment must use detached launch'); }, postCard: async () => 'card', scheduleAction: async () => {},
          launcher: { root: install, timeouts: { defaultSec: 120, perGraph: {}, lagWarnSec: 60, deferSec: 30, hqMax: 12 },
            start: async row => { launched.push(row.graphId); return { pid: 42001, pidStartedAt: new Date(now).toISOString() }; },
            alive: () => true, stop: () => 'stopped' } };
        const events = await tickTriggers(db, tickDeps);
        const assignmentOk = launched.length === 1 && events.some(e => e.event === 'launched');
        ctx.recorder.event('assignment.continues', { launched, events, assignmentOk });
        const ok = budgetOk && timeoutOk && assignmentOk;
        return ok ? { ok: true } : { ok: false, reason: 'desk budget, timeout recovery, or assignment continuation failed',
          diff: JSON.stringify({ budgetOk, timeoutOk, assignmentOk }) };
      } finally { db.close(); }
    } finally { try { process.kill(-meta.pid, 'SIGKILL'); } catch { /* child already stopped */ } }
  },
}, {
  id: 'SLOW-TICK-STARTS-NEXT',
  title: 'A desk whose passes outlive the 30 s budget works on every tick, never twice at once, and every result is read once',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const recipes = recipesFor(join(repo, 'graphs/triggers/gate-desk.yaml'), readFileSync(join(repo, 'graphs/triggers/recipes.yaml'), 'utf8'));
    const seen: Record<string, unknown> = {}, nodeId = 'tick';
    for (const id of ['gate-desk-dispatch', 'gate-desk-agent-tick']) {
      const recipe = recipes[id], m = recipe && 'main_thread' in recipe ? recipe.main_thread : undefined;
      if (!m) return { ok: false, reason: `${id} has no main_thread`, diff: `${id}: expected main_thread; observed none` };
      const root = join(ctx.universeRoot, id), log = join(root, 'passes.log'); mkdirSync(root, { recursive: true });
      const receipt = join(subThreadDir(root, id, nodeId), 'exit');
      // Each look at the clock is 10 s, so a pass that really takes 0.3 s outlives the budget, as at HQ (12-23: 40 to 80 s).
      let clock = Date.parse('2026-12-23T07:00:00Z');
      const deps = { ...liveMainThreadDeps(psProcessStartMs, START_TOLERANCE_MS), now: () => (clock += 10_000), pollMs: 10 };
      const read: string[] = [];
      for (let tick = 1; tick <= 6; tick++) {
        const r = await mainThreadRunBash({ root, graphId: id, nodeId, runId: `r${tick}`, spec: { budgetMs: m.budget_ms, subTimeoutMs: m.sub_timeout_ms, startNext: m.start_next }, deps })(
          `echo begin >> '${log}'; sleep 0.3; echo end >> '${log}'; echo pass-${tick}`, {});
        const said = r.stdout.trim();
        if (said.startsWith('pass-')) read.push(said);
        for (let i = 0; i < 500 && !existsSync(receipt) && existsSync(subThreadDir(root, id, nodeId)); i++) await new Promise(done => setTimeout(done, 10)); // the next tick comes later
      }
      const lines = readFileSync(log, 'utf8').trim().split('\n');
      seen[id] = { passes: lines.filter(l => l === 'begin').length, together: lines.some((l, i) => l === lines[i - 1]), read };
    }
    ctx.recorder.event('gate-desk.passes', seen);
    const want = { passes: 6, together: false, read: ['pass-1', 'pass-2', 'pass-3', 'pass-4', 'pass-5'] };
    return JSON.stringify(Object.values(seen)) === JSON.stringify([want, want]) ? { ok: true } : { ok: false, reason: 'a slow desk does not work on every tick', diff: JSON.stringify(seen) };
  },
}];
