import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import { taExecuteHandler } from '../../../graph-runner/ta-execute-handler.js';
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
    const input = (context: object) => ({ ask: 'Restore trigger', context, prior: {} });
    const execute = (context: object) => runGraph(graph, {
      input: input(context), deps: { root }, quiet: true, routeGraphEvents: false,
    });
    const equal = (name: string, actual: unknown, expected: unknown) =>
      assert.deepEqual(actual, expected, `${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    const stage = () => db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId);
    const request = { action: 'trigger.revive', params: { graphId }, undo: 'Retire this trigger' };
    try {
      db.run(`INSERT OR REPLACE INTO graph_trigger_registry
        (graph_id, decl_json, decl_sha, stage, registered_at, updated_at)
        VALUES (?, ?, 'synthetic', 'retired', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`, [graphId, JSON.stringify({ graphId, file: 'synthetic.yaml' })]);
      for (const bad of [{ action: 'constructor' }, { undo: '' }, { params: { graphId: `--state-root=${root}` } }]) {
        const refused = await execute({ ...request, ...bad });
        equal(`Graph refusal path for ${JSON.stringify(bad)}`, refused.path, ['execute', 'failed']);
        if (bad.action) {
          const error = refused.nodes[0]?.error ?? '';
          equal('Graph unregistered action refusal', error, 'ta-execute has no registered operational executor for action: constructor');
        }
        equal(`Trigger stage after refusing ${JSON.stringify(bad)}`, stage(), { stage: 'retired' });
      }
      equal('Graph approval path', (await execute({ ...request, requiresApproval: true })).path, ['execute', 'needs-human']);
      equal('Trigger stage before execution', stage(), { stage: 'retired' });
      const state = await execute(request);
      ctx.recorder.event('verb-execute', { runId: state.runId, node: state.nodes[0] });
      equal('Graph registered action status', state.status, 'done');
      equal('Graph registered action path', state.path, ['execute', 'done']);
      equal('Graph registered action trigger stage', stage(), { stage: 'live' });
      const receipt = JSON.parse(String(readGraphRun('verb-execute', state.runId, root).nodes[0]!.output));
      const { result, undo } = receipt;
      equal('Graph registered action executor result', result?.executed, true);
      const undoArgv = ['eln', '--config-dir', root, 'loop', 'trigger', 'retire', graphId,
        '--yes', '--json', '--state-root', root];
      equal('Graph recorded undo plan', undo?.argv, undoArgv);
      equal('Graph repeated action path', (await execute(request)).path, ['execute', 'failed']);
      const [bin, ...prefix] = elanousCliArgv();
      await promisify(execFile)(bin!, [...prefix, ...undo.argv.slice(1)]);
      equal('Trigger stage after graph undo', stage(), { stage: 'retired' });

      // Observe the very same envelopes with the exported production handler, not an injected executor.
      let directRecovery: unknown;
      const direct = (context: object) => taExecuteHandler({ ourRun: true, graphId: state.graphId, runId: state.runId,
        nodeId: state.nodes[0]!.nodeId, stateRoot: root, input: input(context), outputs: {},
        beforeEffect: recovery => { directRecovery = recovery; } });
      const unknown = await direct({ ...request, action: 'constructor' });
      equal('Direct unregistered action success', unknown.ok, false);
      equal('Direct unregistered action outcome', unknown.outcome, 'failed');
      equal('Direct unregistered action result', unknown.result, { executed: false, action: 'constructor' });
      equal('Trigger stage after direct refusal', stage(), { stage: 'retired' });
      const handled = await direct(request);
      equal('Direct registered action success', handled.ok, true);
      equal('Direct registered action outcome', handled.outcome, 'done');
      equal('Direct registered action executor result', (handled.result as { executed?: unknown })?.executed, true);
      equal('Direct registered action undo plan', (handled.undo as { argv?: unknown })?.argv, undoArgv);
      equal('Direct pre-effect recovery undo plan', (directRecovery as { undo?: unknown })?.undo, handled.undo);
      equal('Trigger stage after direct execution', stage(), { stage: 'live' });
      await promisify(execFile)(bin!, [...prefix, ...undoArgv.slice(1)]);
      equal('Trigger stage after direct undo', stage(), { stage: 'retired' });
      // Interrupt the first receipt write after the real CLI committed its change.
      const runId = crypto.randomUUID();
      await assert.rejects(runGraph(graph, { runId, quiet: true, routeGraphEvents: false,
        input: { ask: 'Restore trigger', context: request, prior: {} },
        deps: { root, beforePersist(candidate) {
          if (candidate.currentNode?.effectRecovery?.evidence.stage === 'live') throw new Error('interrupt before receipt');
        } },
      }), /interrupt before receipt/, 'Graph interruption: expected interrupt before receipt, observed a different result');
      equal('Trigger stage after interruption', stage(), { stage: 'live' });
      const interrupted = readGraphRun('verb-execute', runId, root);
      equal('Interrupted graph receipt count', interrupted.nodes.length, 0);
      equal('Interrupted graph recovery undo plan', interrupted.currentNode?.effectRecovery?.undo, undo);
      let replays = 0;
      const resumed = await runGraph(graph, { resumeRunId: runId, quiet: true, routeGraphEvents: false,
        deps: { root, inProcessHandlers: { 'ta-execute': () => { replays++; throw new Error('effect replay'); } } } });
      equal('Recovery executor replay count', replays, 0);
      equal('Recovery graph path', resumed.path, ['execute', 'needs-human']);
      const recovered = JSON.parse(String(readGraphRun('verb-execute', runId, root).nodes[0]!.output));
      equal('Recovery result', recovered.result, { graphId, executed: 'unknown' });
      equal('Recovery inspection command', recovered.evidence.inspect, ['eln', '--config-dir', root, 'loop', 'trigger', 'list', '--state-root', root, '--json']);
      equal('Recovery undo plan', recovered.undo, undo);
      ctx.recorder.event('verb-execute-recovery', { runId, recovered });
      await promisify(execFile)(bin!, [...prefix, ...recovered.undo.argv.slice(1)]);
      equal('Trigger stage after recovery undo', stage(), { stage: 'retired' });
      return { ok: true };
    } catch (error) {
      const diff = error instanceof assert.AssertionError ? error.message
        : `Scene execution: expected successful observations, observed ${String(error).split('\n')[0]}`;
      return { ok: false, reason: 'Trigger transition or compensation failed', diff };
    } finally {
      db.close();
    }
  },
}];
