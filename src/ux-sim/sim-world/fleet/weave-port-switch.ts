// WEAVE-PORT-SWITCH partial prerequisite: never activate a corrupt snapshot.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { simCli } from '../../in-process-cli.js';
import { join } from 'node:path';
import { getActiveGraphVersion, loadGraphPublishPolicy, publishGraphVersion } from '../../../graph-runner/graph-publish.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function oldOperationsGraph(id: string): string {
  return [
    `graph_id: ${id}`,
    'version: 1',
    'entry_node: start',
    'terminal_nodes: [done]',
    'nodes:',
    '  - { node_id: start, kind: agent, recipe: none, max_visits: 1 }',
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
    'edges:',
    '  - { from: start, on: outcome, map: { done: done } }',
    '',
  ].join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PORT-SWITCH',
  title: 'Graph snapshot integrity before activation',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'graph.yaml');
    writeFileSync(file, 'id: integrity-test\nversion: "1.0"\n');
    const first = publishGraphVersion({ graphFile: file, root: ctx.universeRoot });
    if (!first.ok) return simWorldFailure('initial publish failed', first.detail);
    writeFileSync(first.active.snapshotPath, 'corrupt\n');
    const retry = publishGraphVersion({ graphFile: file, root: ctx.universeRoot });
    if (retry.ok || retry.error !== 'snapshot_integrity_mismatch') {
      return simWorldFailure('corrupt snapshot activated', 'expected snapshot_integrity_mismatch');
    }
    if (getActiveGraphVersion('integrity-test', ctx.universeRoot)?.activeVersion !== '1.0') {
      return simWorldFailure('active version changed', 'expected 1.0');
    }
    const activeFile = join(ctx.universeRoot, 'graph-publish', loadGraphPublishPolicy().activeFile);
    writeFileSync(activeFile, '[]\n');
    let rejected = false;
    try { getActiveGraphVersion('integrity-test', ctx.universeRoot); } catch { rejected = true; }
    if (!rejected || readFileSync(activeFile, 'utf8') !== '[]\n') {
      return simWorldFailure('corrupt active store accepted', 'expected a read failure without rewriting the store');
    }
    const inventory = join(ctx.universeRoot, 'inventory');
    mkdirSync(inventory, { recursive: true });
    writeFileSync(join(inventory, 'bad.yaml'), 'bad: [');
    const checked = await simCli(['graph', 'weave', inventory, '--all'], {
      allowPaths: [['graph', 'weave']], stateRoot: ctx.universeRoot,
    });
    if (checked.exitCode !== 1) return simWorldFailure('invalid inventory accepted', 'expected exit code 1');

    // The shipped command is exercised against a green inventory, not just its refusal path.
    const switchRoot = join(ctx.universeRoot, 'fleet-switch');
    const operations = join(switchRoot, 'operations');
    mkdirSync(operations, { recursive: true });
    const alpha = join(operations, 'alpha.yaml');
    const bravo = join(operations, 'bravo.yaml');
    writeFileSync(alpha, oldOperationsGraph('weave-port-alpha'));
    writeFileSync(bravo, oldOperationsGraph('weave-port-bravo'));

    let started!: () => void;
    const runStarted = new Promise<void>(resolve => { started = resolve; });
    let continueRun!: () => void;
    const continueRunning = new Promise<void>(resolve => { continueRun = resolve; });
    const runSource = join(import.meta.dir, '../../../../graphs/weave-words-and-our-recipes/graph.yaml');
    const runText = readFileSync(runSource, 'utf8');
    const running = runGraph(runSource, {
      runId: 'pre-switch-run', quiet: true, madeByUs: true,
      deps: { root: join(switchRoot, 'run-state'), beforeNode: started, runBash: async () => {
        await continueRunning;
        return { stdout: '', stderr: '', exitCode: 0 };
      } },
    });
    await runStarted;

    const switchResult = await simCli(['graph', 'weave', operations, '--all', '--switch'], {
      allowPaths: [['graph', 'weave']], stateRoot: switchRoot,
    });
    if (switchResult.exitCode !== 0 || existsSync(alpha) || existsSync(bravo)
      || !existsSync(join(operations, 'alpha.weave.yaml')) || !existsSync(join(operations, 'bravo.weave.yaml'))) {
      return simWorldFailure('green fleet switch did not move every operations graph', JSON.stringify({ exitCode: switchResult.exitCode, stdout: switchResult.stdout, stderr: switchResult.stderr }));
    }

    const rollbackResult = await simCli(['graph', 'weave', operations, '--all', '--rollback'], {
      allowPaths: [['graph', 'weave']], stateRoot: switchRoot,
    });
    if (rollbackResult.exitCode !== 0 || !existsSync(alpha) || !existsSync(bravo)
      || existsSync(join(operations, 'alpha.weave.yaml')) || existsSync(join(operations, 'bravo.weave.yaml'))) {
      return simWorldFailure('fleet rollback did not restore every old graph', JSON.stringify({ exitCode: rollbackResult.exitCode, stdout: rollbackResult.stdout, stderr: rollbackResult.stderr }));
    }

    continueRun();
    const finished = await running;
    const expectedHash = createHash('sha256').update(runText, 'utf8').digest('hex');
    if (finished.status !== 'done' || finished.graphSnapshot?.graphSha !== expectedHash) {
      return simWorldFailure('pre-switch run did not finish on its starting form', JSON.stringify({ status: finished.status, snapshot: finished.graphSnapshot }));
    }
    return { ok: true };
  },
}];
