// RUN-FAILURE-REASON (LANDING-HEAL-LOOP-DEAD-SELF-ESCALATE · 12-04): a run that ends at its failure terminal always says why.
// Expectations are literal strings (independent of the product's constants).
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failedRunReason } from './failure-reason.js';
import { runGraph } from './runner.js';

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe('failedRunReason (pure)', () => {
  test('the last failing node and its recorded reason', () => {
    expect(failedRunReason([
      { nodeId: 'repair', ok: true, output: '{"outcome":"ok"}' },
      { nodeId: 'collect', ok: false, reason: 'Error: GitHub repository unknown outside a git checkout — set GH_REPO' },
      { nodeId: 'failed', ok: true },
    ], 'failed')).toBe('collect: Error: GitHub repository unknown outside a git checkout — set GH_REPO');
  });
  test('a failing node without reason/error falls back to its output why, then to an explicit no-reason marker', () => {
    expect(failedRunReason([{ nodeId: 'judge', ok: false, output: 'noise\n{"outcome":"fail","why":"queue empty"}' }], 'failed')).toBe('judge: queue empty');
    expect(failedRunReason([{ nodeId: 'judge', ok: false, output: '{"outcome":"fail"}' }], 'failed')).toBe('no-reason: node judge failed without a reason');
  });
  test('no failing record: the node that routed to the terminal (outcome fail with exit 0) is named, with its why if any', () => {
    expect(failedRunReason([{ nodeId: 'check', ok: true, output: '{"outcome":"fail","why":"3 PRs refused"}' }, { nodeId: 'failed', ok: true }], 'failed')).toBe('check: 3 PRs refused');
    expect(failedRunReason([{ nodeId: 'check', ok: true, output: '{"outcome":"fail"}' }], 'failed')).toBe('no-reason: node check routed to failed (outcome fail) without a reason');
    expect(failedRunReason([], 'failed')).toBe('no-reason: run ended at failed before any node ran');
  });
});

describe('runner: the run state carries the reason (the trigger registry error column reads it)', () => {
  test('landing-heal shape: collect exits 1 with a stderr line → status failed · reason «collect: …set GH_REPO» (was undefined → «ended at failed»)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'run-failure-reason-'));
    dirs.push(root);
    const graph = join(root, 'graph.yaml');
    writeFileSync(graph, [
      'graph_id: run-failure-reason-sim',
      'version: 1',
      'entry_node: repair',
      'terminal_nodes: [done, failed]',
      'nodes:',
      "  - { node_id: repair, kind: agent, recipe: 'cmd:repair', max_visits: 1 }",
      "  - { node_id: collect, kind: observe, recipe: 'cmd:collect', max_visits: 1 }",
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
      '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
      'edges:',
      '  - { from: repair, on: outcome, map: { ok: collect, fail: collect, error: collect } }',
      '  - { from: collect, on: outcome, map: { ok: done, fail: failed } }',
      '',
    ].join('\n'));
    writeFileSync(join(root, 'recipes.yaml'), [
      'repair:',
      `  command: 'echo ''{"outcome":"ok"}'''`,
      'collect:',
      "  command: 'echo \"Error: GitHub repository unknown outside a git checkout — set GH_REPO\" >&2; exit 1'",
      '',
    ].join('\n'));
    const state = await runGraph(graph, { runId: 'reason-sim-1', quiet: true, deps: { root: join(root, 'state') } });
    expect(state.status).toBe('failed');
    expect(state.path.at(-1)).toBe('failed');
    expect(state.reason).toContain('collect: ');
    expect(state.reason).toContain('set GH_REPO');
  });
});
