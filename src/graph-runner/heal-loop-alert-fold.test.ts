import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { healLoopFailureShape, runGraph } from './runner.js';

const dirs: string[] = [];
afterEach(() => { for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true }); });

function failingHealGraph(root: string): string {
  const terminal = 'failed';
  const graph = join(root, 'heal-loop.yaml');
  writeFileSync(graph, ['graph_id: heal-loop', 'version: 1', `entry_node: ${terminal}`, `terminal_nodes: [${terminal}]`, 'nodes:',
    '  - { node_id: ' + terminal + ', kind: gate, recipe: none, max_visits: 1 }', 'edges:', ''].join('\n'));
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  return graph;
}

test('the failure shape uses the recorded cause and removes the run ID', () => {
  expect(healLoopFailureShape({
    runId: 'heal-aaa', path: ['collect', 'failed'], reason: 'probe unavailable for heal-aaa',
  }, 'Graph heal-loop/heal-aaa failed at failed')).toBe('probe unavailable for <run>');
  expect(healLoopFailureShape({
    runId: 'heal-bbb', path: ['triage', 'failed'], reason: 'no-reason:failed',
  }, 'Graph heal-loop/heal-bbb failed at failed')).toBe('failed · Graph heal-loop/<run> failed at failed');
});

test('repeat heal-loop failures of one shape fold into one OP mail; a different shape still mails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-loop-alert-fold-'));
  dirs.push(root);
  const graph = failingHealGraph(root);
  const alerts: string[] = [];
  for (const runId of ['heal-run-1', 'heal-run-2', 'heal-run-3']) {
    const result = await runGraph(graph, { runId, deps: { root, postOpAlert: (body) => alerts.push(body) } });
    expect(result.status).toBe('failed');
  }
  expect(alerts).toHaveLength(1);
  expect(alerts[0]).toContain('heal-run-1');
  const otherDir = mkdtempSync(join(tmpdir(), 'heal-loop-alert-shape-'));
  dirs.push(otherDir);
  const other = join(otherDir, 'heal-loop.yaml');
  writeFileSync(other, ['graph_id: heal-loop', 'version: 1', 'entry_node: first', 'terminal_nodes: [done, failed]', 'nodes:',
    "  - { node_id: first, kind: agent, recipe: 'cmd:first', max_visits: 1 }",
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
    '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }', 'edges:', ''].join('\n'));
  writeFileSync(join(otherDir, 'recipes.yaml'), 'first:\n  command: "fake first command"\n');
  await runGraph(other, { runId: 'heal-run-4', deps: { root,
    runBash: async () => ({ stdout: '{"outcome":"ok"}', stderr: '', exitCode: 0 }),
    postOpAlert: (body) => alerts.push(body) } });
  expect(alerts).toHaveLength(2);
  expect(alerts[1]).toContain('heal-run-4');
});
