import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import { runSimWorlds } from '../kernel.js';

test('production verb executes and compensates a trigger in the scene instance', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'verb-execute-'));
  try {
    const run = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'graph',
      only: 'VERB-EXECUTE-LIVE-EXECUTORS', stateRoot, runId: 'execute', expectBaseFile: null, isolate: 'inline' });
    expect(run.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);

test('production CLI uncertainty preserves concrete undo, while a verified no-op fails closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'revive-receipts-'));
  const previous = process.env.ELANOUS_RUNTIME_ROOT;
  try {
    mkdirSync(join(root, 'bin'));
    process.env.ELANOUS_RUNTIME_ROOT = root;
    const graphId = 'receipt-target';
    for (const [mode, code] of Object.entries({
      timeout: 'setInterval(() => {}, 1000)',
      malformed: 'console.log("{")',
      mismatch: 'console.log(JSON.stringify({ graphId: "other", changed: true, was: "retired", stage: "live" }))',
      unchanged: 'console.log(JSON.stringify({ graphId: "receipt-target", changed: false, was: "live", stage: "live" }))',
    })) {
      writeFileSync(join(root, 'bin', 'elanous.mjs'), code);
      const state = await runGraph(join(process.cwd(), 'graphs/units/verbs/execute.yaml'), {
        input: { ask: 'trigger.revive', context: { params: { graphId }, undo: 'Check first' }, prior: {} },
        deps: { root }, quiet: true, routeGraphEvents: false,
      });
      const receipt = JSON.parse(String(readGraphRun('verb-execute', state.runId, root).nodes[0]!.output));
      if (mode === 'unchanged') {
        expect(state.path).toEqual(['execute', 'failed']);
        expect(receipt).toMatchObject({ result: { executed: false }, undo: 'Check first' });
      } else {
        expect(state.path).toEqual(['execute', 'needs-human']);
        expect(receipt.result).toEqual({ executed: 'unknown', graphId });
        expect(receipt.undo.argv).toEqual(['eln', '--config-dir', root, 'loop', 'trigger', 'retire', graphId,
          '--yes', '--json', '--state-root', root]);
      }
    }
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
    else process.env.ELANOUS_RUNTIME_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
