// CORE-FINDINGS-GRAPH-RUNNER-2-4: preserve the shipped scenarios and check the three repairs.
import { deepStrictEqual, strictEqual, match, ok } from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { Command } from 'commander';
import { registerGraphCommands } from '../../../graph-runner/graph-cli.js';
import { readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import { fileQueueStore, pickTrain } from '../../../land-graph/train/queue.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { join } from 'node:path';
import { cli, machine } from '../desktop/win-doctor-fix-row-isolation.js';
import { simWorldScenarios as remember } from './VERB-REMEMBER-LIVE-CALLER.js';
import { simWorldScenarios as train } from '../hands/train-culprit-reboard-after-handoff.js';
import { simWorldScenarios as doctor } from '../desktop/win-doctor-fix-row-isolation.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-GRAPH-RUNNER-2',
  title: 'Integrated scene checks all three shipped repairs',
  async run(ctx) {
    for (const scene of [remember[0]!, train[0]!, doctor[0]!]) {
      const universeRoot = join(ctx.universeRoot, scene.id);
      mkdirSync(universeRoot, { recursive: true });
      const outcome = await scene.run({ ...ctx, scenarioId: scene.id, universeRoot });
      if (!outcome.ok) return outcome;
    }
    // An unrelated user's folder and matching unlocked sibling lock do not establish ownership.
    const m = machine(join(ctx.universeRoot, 'unowned-staging'), ctx.seed);
    m.state.lock = false;
    const unowned = m.plant('.venv-staging-user-data');
    writeFileSync(unowned + '.lock', 'user lock');
    const result = await cli(m);
    strictEqual(result.code, 1);
    ok(existsSync(join(unowned, 'keep.bin')), 'unowned user data must survive');
    strictEqual(readFileSync(join(unowned, 'keep.bin'), 'utf8'), '.venv-staging-user-data');
    ok(existsSync(unowned + '.lock'), 'unowned lock must survive');
    strictEqual(readFileSync(unowned + '.lock', 'utf8'), 'user lock');
    match(result.text, /Skipped staging with unverified ownership/);
    // A push arriving during the resolver must not be consumed with the refused old row.
    const queueFile = join(ctx.universeRoot, 'concurrent-push.queue');
    writeFileSync(queueFile, '48344|old rejected head\n');
    const queue = fileQueueStore(queueFile);
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const boarded = await pickTrain({
      queue,
      resolve: async () => {
        appendFileSync(queueFile, '48344|new push\n');
        return { cars: [], skipped: [{ pr: 48344, why: 'old head rejected' }] };
      },
      runTrain: async () => emptyTrainResult(), ledger: () => {}, wait: async () => {},
    }, policy, new Set(), new Set());
    deepStrictEqual(boarded, []);
    strictEqual(readFileSync(queueFile, 'utf8'), '48344|new push\n');
    // Generate a real paused non-remember run with an item-bound approval before deleting its source.
    const graphRoot = join(ctx.universeRoot, 'missing-graph');
    mkdirSync(graphRoot, { recursive: true });
    const graphFile = join(graphRoot, 'flow.yaml');
    writeFileSync(join(graphRoot, 'recipes.yaml'), 'ok:\n  approval: Promote it?\n');
    writeFileSync(graphFile, `graph_id: missing-graph
version: 1
entry_node: w
terminal_nodes: [done, failed]
nodes:
  - { node_id: w, kind: agent, recipe: 'handler:w', max_visits: 1 }
  - { node_id: ok, kind: hitl, recipe: 'approval:ok', max_visits: 1, input: { memorySourceNode: w, memoryKey: k, memoryTarget: template } }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: w, on: outcome, map: { done: ok, failed: failed } }
  - { from: ok, on: outcome, map: { approved: done, rejected: failed } }
`);
    const rows: { id: string; scope: 'instance'; runId: string; key: string; text: string }[] = [];
    const port = {
      async read() { return rows; },
      async write(i: { runId: string; key: string; text: string }) {
        const row = { id: 'item-1', scope: 'instance' as const, runId: i.runId, key: i.key, text: i.text };
        rows.push(row); return row;
      },
      async promote() { throw new Error('unexpected promotion'); },
    };
    const paused = await runGraph(graphFile, { runId: 'run-1', deps: {
      root: graphRoot, memory: { port, tenant: 'fixture' },
      inProcessHandlers: { w: () => ({ ok: true, outcome: 'done', memory: { write: [{ key: 'k', text: 'lesson' }] } }) },
    } as never });
    strictEqual(paused.status, 'awaiting-approval');
    strictEqual(paused.pending?.memoryItemId, 'item-1');
    unlinkSync(graphFile);
    const program = new Command();
    registerGraphCommands(program, { root: graphRoot, processStartMs: () => Date.parse(paused.pidStartedAt!) });
    const oldExit = process.exitCode;
    try {
      process.exitCode = 0;
      await program.parseAsync(['graph', 'approve', 'missing-graph', 'run-1', '--by', 'alice'], { from: 'user' });
      strictEqual(process.exitCode, 0);
      strictEqual(readGraphRun('missing-graph', 'run-1', graphRoot).pending?.decision, 'approved');
      strictEqual(readGraphRun('missing-graph', 'run-1', graphRoot).pending?.decidedBy, 'alice');
    } finally { process.exitCode = oldExit; }
    return { ok: true };
  },
}];
