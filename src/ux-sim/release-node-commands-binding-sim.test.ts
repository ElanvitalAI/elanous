import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { RELEASE_NODE_COMMANDS } from '../graph-runner/runner.js';
import { requireInProcessHandler } from '../graph-runner/in-process-registry.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';

type ReleaseNode = { nodeId: string; recipe: string };
type ReleaseGraph = { nodes: readonly ReleaseNode[]; terminalNodes: readonly string[] };
type Recipe = { command?: string; approval?: string };
type Bindings = Readonly<Record<string, { recipe: string; command?: string }>>;

function bindingDefects(graph: ReleaseGraph, recipes: Record<string, Recipe>, bindings: Bindings): string[] {
  const defects: string[] = [];
  for (const node of graph.nodes) {
    const binding = bindings[node.nodeId];
    if (!binding) {
      defects.push(`${node.nodeId}: missing RELEASE_NODE_COMMANDS binding`);
      continue;
    }
    if (binding.recipe !== node.recipe) defects.push(`${node.nodeId}: recipe ${binding.recipe} != graph ${node.recipe}`);
    const commandRole = node.recipe.startsWith('cmd:') ? node.recipe.slice('cmd:'.length) : undefined;
    const approvalRole = node.recipe.startsWith('approval:') ? node.recipe.slice('approval:'.length) : undefined;
    if (commandRole) {
      const recipeCommand = recipes[commandRole]?.command;
      if (!recipeCommand) defects.push(`${node.nodeId}: graph command recipe ${commandRole} has no command`);
      else if (binding.command !== recipeCommand) defects.push(`${node.nodeId}: bound command does not match recipe ${commandRole}`);
    } else if (approvalRole) {
      if (!recipes[approvalRole]?.approval) defects.push(`${node.nodeId}: graph approval recipe ${approvalRole} has no approval`);
      if (binding.command !== undefined) defects.push(`${node.nodeId}: approval binding unexpectedly has a command`);
    } else if (node.recipe.startsWith('handler:')) {
      try {
        requireInProcessHandler(node.recipe, node.nodeId, undefined);
      } catch {
        defects.push(`${node.nodeId}: unregistered graph handler ${node.recipe}`);
      }
      if (binding.command !== undefined) defects.push(`${node.nodeId}: handler binding unexpectedly has a command`);
    } else if (node.recipe === 'none' && binding.command !== undefined) {
      defects.push(`${node.nodeId}: none binding unexpectedly has a command`);
    } else if (node.recipe !== 'none') {
      defects.push(`${node.nodeId}: unsupported graph recipe ${node.recipe}`);
    }
    const terminal = graph.terminalNodes.includes(node.nodeId);
    if (terminal !== (node.nodeId === 'done' || node.nodeId === 'failed')) {
      defects.push(`${node.nodeId}: terminal declaration differs from runner contract`);
    }
  }
  return defects;
}

test('RELEASE-NODE-COMMANDS-BINDING sim: every release graph node matches a runner and recipe command binding', () => {
  const root = join(import.meta.dir, '../..');
  const graphPath = join(root, 'graphs/release/release-loop.yaml');
  const parsed = parseGraphTemplateYaml(readFileSync(graphPath, 'utf8'), graphPath);
  expect(parsed.errors).toEqual([]);
  if (!parsed.template) throw new Error('Release graph did not parse');
  const graph: ReleaseGraph = parsed.template;
  const recipes = parseYaml(readFileSync(join(root, 'graphs/release/recipes.yaml'), 'utf8')) as Record<string, Recipe>;
  const pluginBindings = JSON.parse(readFileSync(join(root, 'graphs/release/node-command-bindings.json'), 'utf8')) as Bindings;
  const effectiveBindings = { ...pluginBindings, ...RELEASE_NODE_COMMANDS };

  expect(bindingDefects(graph, recipes, effectiveBindings)).toEqual([]);
  expect(RELEASE_NODE_COMMANDS['emergency-switch']).toEqual({
    recipe: 'cmd:emergency-switch', command: 'bun scripts/release-loop/emergency-publish-switch-sim.ts',
  });

  // Mutation proof: both an omitted binding and a newly declared graph node are rejected.
  const missingEmergency = { ...effectiveBindings };
  delete (missingEmergency as Record<string, { recipe: string; command?: string }>)['emergency-switch'];
  expect(bindingDefects(graph, recipes, missingEmergency)).toContain('emergency-switch: missing RELEASE_NODE_COMMANDS binding');
  const addedNode = { ...graph, nodes: [...graph.nodes, { nodeId: 'new-release-node', recipe: 'cmd:new-release-node' }] };
  expect(bindingDefects(addedNode, recipes, effectiveBindings)).toContain('new-release-node: missing RELEASE_NODE_COMMANDS binding');

  const unknownHandlerGraph = { ...graph, nodes: graph.nodes.map(node => node.nodeId === 'release-published-event'
    ? { ...node, recipe: 'handler:not-registered' } : node) };
  const unknownHandlerBindings = { ...effectiveBindings, 'release-published-event': { recipe: 'handler:not-registered' } };
  expect(bindingDefects(unknownHandlerGraph, recipes, unknownHandlerBindings)).toContain('release-published-event: unregistered graph handler handler:not-registered');
  const handlerWithCommand = { ...effectiveBindings, 'release-published-event': { recipe: 'handler:release-published', command: 'unexpected' } };
  expect(bindingDefects(graph, recipes, handlerWithCommand)).toContain('release-published-event: handler binding unexpectedly has a command');
});
