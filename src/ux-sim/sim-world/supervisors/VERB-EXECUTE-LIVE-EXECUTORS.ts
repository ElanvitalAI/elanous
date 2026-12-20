import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import { elanousCliArgv } from '../../../instance/cli-bin.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VERB-EXECUTE-LIVE-EXECUTORS',
  title: 'Execute a reversible trigger transition through the production verb',
  async run(ctx) {
    const root = ctx.universeRoot;
    const db = openTriggerRegistry(root);
    const graphId = 'synthetic-retired-trigger';
    const graph = fileURLToPath(new URL('../../../../graphs/units/verbs/execute.yaml', import.meta.url));
    const execute = (context: object) => runGraph(graph, {
      input: { ask: 'Restore trigger', context, prior: {} }, deps: { root }, quiet: true, routeGraphEvents: false,
    });
    const stage = () => db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId);
    const request = { action: 'trigger.revive', params: { graphId }, undo: 'Retire this trigger' };
    try {
      db.run(`INSERT OR REPLACE INTO graph_trigger_registry
        (graph_id, decl_json, decl_sha, stage, registered_at, updated_at)
        VALUES (?, ?, 'synthetic', 'retired', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`, [graphId, JSON.stringify({ graphId, file: 'synthetic.yaml' })]);
      for (const bad of [{ action: 'constructor' }, { undo: '' }, { params: { graphId: `--state-root=${root}` } }]) {
        const refused = await execute({ ...request, ...bad });
        assert.deepEqual(refused.path, ['execute', 'failed']);
        if (bad.action) assert.match(refused.nodes[0]!.error!, /no registered operational executor/);
      }
      assert.deepEqual((await execute({ ...request, requiresApproval: true })).path, ['execute', 'needs-human']);
      assert.deepEqual(stage(), { stage: 'retired' });
      const state = await execute(request);
      ctx.recorder.event('verb-execute', { runId: state.runId, node: state.nodes[0] });
      assert.equal(state.status, 'done', JSON.stringify(state.nodes[0]));
      assert.deepEqual(state.path, ['execute', 'done'], JSON.stringify(state.nodes[0]));
      assert.deepEqual(stage(), { stage: 'live' });
      const { result, undo } = JSON.parse(String(readGraphRun('verb-execute', state.runId, root).nodes[0]!.output));
      assert.equal(result.executed, true);
      assert.deepEqual(undo.argv, ['eln', '--config-dir', root, 'loop', 'trigger', 'retire', graphId,
        '--yes', '--json', '--state-root', root]);
      assert.deepEqual((await execute(request)).path, ['execute', 'failed']);
      const [bin, ...prefix] = elanousCliArgv();
      await promisify(execFile)(bin!, [...prefix, ...undo.argv.slice(1)]);
      assert.deepEqual(stage(), { stage: 'retired' });
      // Interrupt the first receipt write after the real CLI committed its change.
      const runId = crypto.randomUUID();
      await assert.rejects(runGraph(graph, { runId, quiet: true, routeGraphEvents: false,
        input: { ask: 'Restore trigger', context: request, prior: {} },
        deps: { root, beforePersist(candidate) {
          if (candidate.currentNode?.effectRecovery?.evidence.stage === 'live') throw new Error('interrupt before receipt');
        } },
      }), /interrupt before receipt/);
      assert.deepEqual(stage(), { stage: 'live' });
      const interrupted = readGraphRun('verb-execute', runId, root);
      assert.equal(interrupted.nodes.length, 0);
      assert.deepEqual(interrupted.currentNode?.effectRecovery?.undo, undo);
      let replays = 0;
      const resumed = await runGraph(graph, { resumeRunId: runId, quiet: true, routeGraphEvents: false,
        deps: { root, inProcessHandlers: { 'ta-execute': () => { replays++; throw new Error('effect replay'); } } } });
      assert.equal(replays, 0);
      assert.deepEqual(resumed.path, ['execute', 'needs-human']);
      const recovered = JSON.parse(String(readGraphRun('verb-execute', runId, root).nodes[0]!.output));
      assert.deepEqual(recovered.result, { graphId, executed: 'unknown' });
      assert.deepEqual(recovered.evidence.inspect, ['eln', '--config-dir', root, 'loop', 'trigger', 'list', '--state-root', root, '--json']);
      assert.deepEqual(recovered.undo, undo);
      ctx.recorder.event('verb-execute-recovery', { runId, recovered });
      await promisify(execFile)(bin!, [...prefix, ...recovered.undo.argv.slice(1)]);
      assert.deepEqual(stage(), { stage: 'retired' });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Trigger transition or compensation failed', diff: String(error) };
    } finally {
      db.close();
    }
  },
}];
