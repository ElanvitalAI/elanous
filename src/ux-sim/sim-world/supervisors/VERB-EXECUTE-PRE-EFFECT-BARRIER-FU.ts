import { strict as assert } from 'node:assert';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { manageGraphRun, readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import { createTaExecuteHandler } from '../../../graph-runner/ta-execute-handler.js';
import { openTriggerRegistry, reviveTrigger, retireTrigger } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VERB-EXECUTE-PRE-EFFECT-BARRIER-FU',
  title: 'Keep an unconfirmed trigger change across a requested rewind',
  async run(ctx) {
    const root = ctx.universeRoot;
    const graph = fileURLToPath(new URL('../../../../graphs/units/verbs/execute.yaml', import.meta.url));
    // Give the production verb a predecessor so a rewind can cross the interrupted visit.
    const graphSource = oldFormText(readFileSync(graph, 'utf8'), graph)
      .replace('entry_node: execute', 'entry_node: prepare')
      .replace('\nnodes:', '\nnodes:\n  - { node_id: prepare, kind: gate, recipe: none, max_visits: 1 }')
      .replace('\nedges:', '\nedges:\n  - { from: prepare, to: execute }');
    const db = openTriggerRegistry(root);
    const graphId = 'rewind-probe';
    const runId = crypto.randomUUID();
    const common = { quiet: true, madeByUs: true as const, routeGraphEvents: false };
    try {
      db.run(`INSERT INTO graph_trigger_registry (graph_id, decl_json, decl_sha, stage, registered_at, updated_at)
        VALUES (?, ?, 'synthetic', 'retired', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [graphId, JSON.stringify({ graphId, file: 'synthetic.yaml' })]);
      // Use the registry operation in-process so host CLI startup time cannot mask the crash.
      const live = createTaExecuteHandler({ executors: {
        'trigger.revive': ({ beforeEffect, undo }) => {
          assert.ok(beforeEffect);
          beforeEffect({ result: { executed: 'unknown', graphId }, undo, evidence: { graphId } });
          const result = reviveTrigger(db, graphId);
          return { ok: result.changed, result, evidence: { stage: result.stage } };
        },
      } });
      // The changed text stands in for a graph of ours; the door itself is measured in graph/UNTRUSTED-GRAPH-CANNOT-EXECUTE.
      const handler: typeof live = context => live({ ...context, ourRun: true });
      await assert.rejects(runGraph(graph, { ...common, graphSource, runId,
        input: { ask: 'trigger.revive', context: { params: { graphId }, undo: { retire: graphId } }, prior: {} },
        deps: { root, inProcessHandlers: { 'ta-execute': handler }, beforePersist(state) {
          if (state.currentNode?.effectRecovery?.evidence.stage === 'live') throw new Error('lost receipt');
        } },
      }), /lost receipt/);
      assert.deepEqual(db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId), { stage: 'live' });
      const stopped = manageGraphRun('verb-execute', runId, 'stop', root, () => null);
      const plan = stopped.nodes.at(-1)?.effectRecovery;
      assert.ok(plan);
      assert.deepEqual(plan.result, { executed: 'unknown', graphId });
      let calls = 0;
      const resume = { ...common, resumeRunId: runId, deps: { root, inProcessHandlers: {
        'ta-execute': () => { calls++; throw new Error('duplicate dispatch'); },
      } } };
      const refused = await runGraph(graph, { ...resume, fromNodeId: 'prepare' }).catch(String);
      assert.equal(calls, 0, 'rewind dispatched the handler again');
      assert.match(String(refused), /unresolved effect.*--from execute/);
      assert.deepEqual(readGraphRun('verb-execute', runId, root).nodes, stopped.nodes);
      const recovered = await runGraph(graph, { ...resume, fromNodeId: 'execute' });
      assert.equal(calls, 0);
      assert.deepEqual(recovered.path, ['prepare', 'execute', 'needs-human']);
      const receipt = JSON.parse(String(recovered.nodes[1]!.output));
      assert.deepEqual(receipt.result, plan.result);
      assert.equal(receipt.undo.retire, graphId);
      assert.equal(retireTrigger(db, receipt.undo.retire).was, 'live');
      ctx.recorder.event('execute-rewind', { runId, calls, receipt });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Unsafe execute rewind', diff: String(error) };
    } finally {
      db.close();
    }
  },
}];
