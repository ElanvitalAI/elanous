// GRAPH-TRIGGER-LLM-INJECT (12-21 · flow-council chair «decision node requires an injected LLM (deps.callLLM)»):
// a trigger-launched run (`eln loop trigger run-launch`) must carry the same brain door as `eln graph run`.
// SimKit: the brain is a fake door — a trigger-launched `mode: llm` decision decides with it; with no door the run is refused
// before it starts (failed launch row with the reason → the tick's exception card), never a silent node failure.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimLaunch, graphLlmNodes, listLaunches, runLaunchChild } from './trigger-launch.js';
import { openTriggerRegistry } from './trigger-registry.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const GRAPH = `graph_id: sim-llm-decide
version: 1
entry_node: decide
terminal_nodes: [done, failed]
nodes:
  - node_id: decide
    kind: decision
    recipe: none
    max_visits: 1
    decision:
      mode: llm
      choices: [go, hold]
      prompt: Decide whether the sim council goes or holds.
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: decide, on: outcome, map: { go: done, hold: done, failed: failed, hitl: failed, fail: failed } }
`;

function world(runId: string) {
  const base = mkdtempSync(join(tmpdir(), 'trig-llm-')); dirs.push(base);
  const stateRoot = join(base, 'state');
  const db = openTriggerRegistry(stateRoot);
  const graphPath = join(base, 'sim-llm-decide.yaml'); writeFileSync(graphPath, GRAPH); writeFileSync(join(base, 'recipes.yaml'), '{}\n');
  claimLaunch(db, { runId, graphId: 'sim-llm-decide', window: '2026-12-21T08:00:00.000Z', attempt: 1, launchKey: `sim-llm-decide@w#${runId}`,
    graphPath, startedAt: '2026-12-21T08:00:01.000Z', timeoutSec: 60, inputJson: '{}' });
  return { db, stateRoot, graphPath, base };
}

test('graphLlmNodes lists prompt · classify · llm decisions, not rule decisions', () => {
  const { db, graphPath } = world('scan');
  try { expect(graphLlmNodes(graphPath)).toEqual(['decide']); } finally { db.close(); }
  expect(graphLlmNodes(join(import.meta.dir, '../../graphs/triggers/flow-council.yaml'))).toEqual(['chair']);
  expect(graphLlmNodes('/nonexistent/graph.yaml')).toEqual([]);
});

test('a trigger-launched llm decision decides with the injected brain door', async () => {
  const { db, stateRoot } = world('run-brain');
  const prompts: string[] = [];
  const brain = async () => async (prompt: string) => { prompts.push(prompt); return '{"choice":"go","rationale":"sim","confidence":0.9}'; };
  try {
    const result = await runLaunchChild(db, 'run-brain', stateRoot, undefined, () => new Date('2026-12-21T08:00:05.000Z'), brain);
    expect(result).toEqual({ status: 'done' });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('Decide whether the sim council goes or holds.');
    expect(listLaunches(db).map(l => `${l.runId}:${l.status}`)).toEqual(['run-brain:done']);
    expect(existsSync(join(stateRoot, 'graph-runs', 'sim-llm-decide', 'run-brain.json'))).toBe(true);
  } finally { db.close(); }
});

test('no brain door → refused before start with the reason on the launch row (no run state written)', async () => {
  const { db, stateRoot } = world('run-nobrain');
  try {
    const result = await runLaunchChild(db, 'run-nobrain', stateRoot, undefined, () => new Date('2026-12-21T08:00:05.000Z'), async () => null);
    expect(result.status).toBe('failed');
    expect(result.error).toBe('refused before start: LLM nodes [decide] but no brain door (deps.callLLM) resolved');
    const [row] = listLaunches(db);
    expect(row?.status).toBe('failed');
    expect(row?.error).toContain('refused before start');
    expect(existsSync(join(stateRoot, 'graph-runs', 'sim-llm-decide', 'run-nobrain.json'))).toBe(false);
  } finally { db.close(); }
});
