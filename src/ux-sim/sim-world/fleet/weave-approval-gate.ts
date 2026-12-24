import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { parseOldForm } from '../../../graph-v2/same-engine-input.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { decideGraphApproval, runGraph } from '../../../graph-runner/runner.js';
import { resolveNodeRecipe } from '../../../graph-runner/runner/handler-call.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const source = `apiVersion: elanous.dev/graph/v2
graph: { id: approval-scene, version: 1.0.0, layer: flow, purpose: Approval }
policy: { hitl: [ask] }
entry: ask
terminal: [done, failed]
nodes:
  - id: ask
    type: hitl
    with: { approval: 'Ship the release?' }
    hitl:
      options:
        - { key: y, exit: approved }
        - { key: N, exit: rejected, default: true }
edges:
  - { from: ask, on: outcome, map: { approved: done, rejected: failed } }
`;
// Inventory every graph file, including packs. Do not assume a filename or a recipe list.
function yamlFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? yamlFiles(path) : entry.isFile() && /\.ya?ml$/.test(entry.name) ? [path] : [];
  });
}
function checkExistingGates(): number {
  let count = 0;
  for (const file of [...yamlFiles(resolve('graphs')), ...yamlFiles(resolve('packs'))]) {
    const text = readFileSync(file, 'utf8');
    // Files outside the graph format are not graph candidates.
    if (!/recipe:\s*['\"]?approval:/.test(text)) continue;
    const raw = parse(text) as { nodes?: Array<{ recipe?: string }> };
    if (!Array.isArray(raw?.nodes)) continue;
    const old = parseOldForm(text, file);
    assert.deepEqual(old.errors, [], file);
    const converted = weaveFromOldForm(text);
    const lowered = lowerGraphV2(converted.text, { trustedRecipes: true, warnUnknownWords: true, label: file });
    assert.deepEqual(lowered.errors, [], file);
    const recipes = parse(readFileSync(join(dirname(file), 'recipes.yaml'), 'utf8'));
    for (const node of old.template!.nodes.filter(n => n.recipe.startsWith('approval:'))) {
      const woven = lowered.template!.nodes.find(n => n.nodeId === node.nodeId);
      assert.ok(woven, `${file}: missing ${node.nodeId}`);
      assert.equal(woven.recipe, node.recipe, `${file}: recipe`);
      assert.deepEqual(lowered.template!.edges.filter(edge => edge.from === node.nodeId), old.template!.edges.filter(edge => edge.from === node.nodeId), `${file}: exits`);
      const before = resolveNodeRecipe(node, recipes, new Set());
      const after = resolveNodeRecipe(woven, recipes, new Set());
      assert.ok(before.approval?.approval, `${file}: missing question`);
      assert.deepEqual(after, before, `${file}: question or command`);
      count++;
    }
  }
  assert.equal(count, 48, 'approval inventory changed; review the new gates');
  return count;
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-APPROVAL-GATE', title: 'Weave approval preserves the question and exits',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'approval');
      mkdirSync(root, { recursive: true });
      const file = join(root, 'graph.yaml');
      writeFileSync(file, source);
      const parked = await runGraph(file, { quiet: true, runId: 'first', deps: { root } });
      assert.equal(parked.status, 'awaiting-approval');
      assert.equal(parked.nodes.length, 0);
      assert.equal(parked.pending?.message, 'Ship the release? y → approved, N → rejected (default)');
      decideGraphApproval('approval-scene', 'first', 'approved', 'person', root);
      const done = await runGraph(file, { quiet: true, resumeRunId: 'first', deps: { root } });
      assert.equal(done.status, 'done');
      assert.equal(done.path.at(-1), 'done');
      assert.throws(() => decideGraphApproval('approval-scene', 'first', 'rejected', 'person', root));
      const again = await runGraph(file, { quiet: true, runId: 'second', deps: { root } });
      assert.equal(again.status, 'awaiting-approval');
      decideGraphApproval('approval-scene', 'second', 'rejected', 'person', root);
      const rejected = await runGraph(file, { quiet: true, resumeRunId: 'second', deps: { root } });
      assert.equal(rejected.path.at(-1), 'failed');
      const lowered = lowerGraphV2(source.replace("    with: { approval: 'Ship the release?' }", "    recipe: 'approval:ship'"), { trustedRecipes: true });
      assert.deepEqual(lowered.errors, []);
      const node = lowered.template!.nodes[0]!;
      const resolved = resolveNodeRecipe(node, { ship: { approval: 'Ship the release?', command: 'echo shipped' } }, new Set());
      assert.equal(resolved.approval?.approval, 'Ship the release? y → approved, N → rejected (default)');
      assert.equal(resolved.command?.command, 'echo shipped');
      const existingGates = checkExistingGates();
      ctx.recorder.event('approval', { parked: parked.status, approved: done.path.at(-1), rejected: rejected.path.at(-1), recipe: resolved.approval?.approval, existingGates });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
