import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import { createTaExecuteHandler, type ExecuteActionRequest, type OperationalExecutor } from '../../../graph-runner/ta-execute-handler.js';
import { liveExecutors } from '../../../graph-runner/ta-live-executors.js';
import { elanousCliArgv } from '../../../instance/cli-bin.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

// VERB-EXECUTE-PRE-EFFECT-BARRIER-FU-RECEIPT: the pre-effect barrier must be durable BEFORE the
// effect dispatches, and a runner crash before the ledger receipt must resume without
// re-invoking the handler (no effect replay) and without losing the first undo plan.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VERB-EXECUTE-PRE-EFFECT-BARRIER-FU-RECEIPT',
  title: 'The pre-effect barrier persists before dispatch and survives a crash before the receipt without replay',
  async run(ctx) {
    const root = ctx.universeRoot;
    const db = openTriggerRegistry(root);
    const graphId = 'synthetic-barrier-trigger';
    const graph = fileURLToPath(new URL('../../../../graphs/units/verbs/execute.yaml', import.meta.url));
    const request = { action: 'trigger.revive', params: { graphId }, undo: 'Retire this trigger' };
    const stage = () => db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId);
    const run = promisify(execFile);
    try {
      db.run(`INSERT OR REPLACE INTO graph_trigger_registry
        (graph_id, decl_json, decl_sha, stage, registered_at, updated_at)
        VALUES (?, ?, 'synthetic', 'retired', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`, [graphId, JSON.stringify({ graphId, file: 'synthetic.yaml' })]);

      // Phase A — the barrier reaches the ledger BEFORE the effect dispatches.
      let barrierBeforeEffect = false;
      const revive: OperationalExecutor = liveExecutors['trigger.revive']!;
      const ordered: OperationalExecutor = async (req: ExecuteActionRequest) => {
        const original = req.beforeEffect;
        if (!original) throw new Error('Trigger revival requires a durable effect barrier');
        return revive({ ...req, beforeEffect: plan => {
          original(plan);
          const persisted = readGraphRun(req.graphId, req.runId, root);
          barrierBeforeEffect = Boolean(persisted.currentNode?.effectRecovery?.undo);
        } });
      };
      const first = await runGraph(graph, { input: { ask: 'Restore trigger', context: request, prior: {} },
        deps: { root, inProcessHandlers: { 'ta-execute': createTaExecuteHandler({ executors: { 'trigger.revive': ordered } }) } },
        quiet: true, routeGraphEvents: false });
      assert.equal(first.status, 'done', JSON.stringify(first.nodes[0]));
      assert.equal(barrierBeforeEffect, true, 'the effect barrier must be in the ledger before the effect dispatches');
      ctx.recorder.event('verb-execute-barrier-order', { runId: first.runId, barrierBeforeEffect });

      // Phase B — crash before the receipt: the barrier survives and resume never replays the handler.
      const [bin, ...prefix] = elanousCliArgv();
      const undo = { argv: ['eln', '--config-dir', root, 'loop', 'trigger', 'retire', graphId, '--yes', '--json', '--state-root', root] };
      await run(bin!, [...prefix, ...undo.argv.slice(1)]);
      assert.deepEqual(stage(), { stage: 'retired' });
      const runId = crypto.randomUUID();
      await assert.rejects(runGraph(graph, { runId, quiet: true, routeGraphEvents: false,
        input: { ask: 'Restore trigger', context: request, prior: {} }, deps: { root, beforePersist(candidate) {
          if (candidate.currentNode?.effectRecovery?.evidence.stage === 'live') throw new Error('crash before receipt');
        } } }), /crash before receipt/);
      assert.deepEqual(stage(), { stage: 'live' });
      const interrupted = readGraphRun('verb-execute', runId, root);
      assert.equal(interrupted.nodes.length, 0);
      assert.deepEqual(interrupted.currentNode?.effectRecovery?.undo, undo);
      ctx.recorder.event('verb-execute-barrier-interrupted', { runId, undo });
      let replays = 0;
      const resumed = await runGraph(graph, { resumeRunId: runId, quiet: true, routeGraphEvents: false,
        deps: { root, inProcessHandlers: { 'ta-execute': () => { replays++; throw new Error('effect replay'); } } } });
      assert.equal(replays, 0);
      assert.deepEqual(resumed.path, ['execute', 'needs-human']);
      const recovered = JSON.parse(String(readGraphRun('verb-execute', runId, root).nodes[0]!.output));
      assert.deepEqual(recovered.result, { graphId, executed: 'unknown' });
      assert.deepEqual(recovered.undo, undo);
      await run(bin!, [...prefix, ...recovered.undo.argv.slice(1)]);
      assert.deepEqual(stage(), { stage: 'retired' });
      ctx.recorder.event('verb-execute-barrier-recovered', { runId, replays });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Pre-effect barrier or crash recovery failed', diff: String(error) };
    } finally {
      db.close();
    }
  },
}];
