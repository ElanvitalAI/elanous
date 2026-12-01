// IMPLEMENT-LOOP-RECIPES-HANDLERS (0.4.4 · W4 4e):
// Verifies graphs/implement-loop.yaml has 0 documentation-only recipes:
//   - every non-subgraph node declares an executable `handler:<id>` recipe
//   - every subgraph node declares `call: <unit>@<v>` (with `recipe: none`)
//   - core pipeline nodes match graphs/self-implement/si-pipeline.yaml (`handler:si-<node>`)
//   - catalog inspection reports 0 legacy unknown-role issues
//   - real runGraph() dispatches the declared `handler:` recipes from graphs/implement-loop.yaml end-to-end
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { runGraph } from '../graph-runner/runner.js';
import type { InProcessHandlerRegistry } from '../graph-runner/in-process-registry.js';
import { inspectRecipesAgainstCatalog, loadNodeCatalog } from './graph-catalog.js';
import { parseGraphTemplateYaml } from './graph-yaml.js';
import { PIPELINE_EDGES_BY_NODE } from './pipeline-shape.js';

const REPO = resolve(import.meta.dir, '../..');
const IMPLEMENT_LOOP_PATH = join(REPO, 'graphs/implement-loop.yaml');
const SI_PIPELINE_PATH = join(REPO, 'graphs/self-implement/si-pipeline.yaml');

describe('IMPLEMENT-LOOP-RECIPES-HANDLERS (W4 4e)', () => {
  test('graphs/implement-loop.yaml has 0 documentation-only recipes: every node uses handler: or call:', () => {
    const source = readFileSync(IMPLEMENT_LOOP_PATH, 'utf8');
    const parsed = parseGraphTemplateYaml(source, 'implement-loop.yaml');
    expect(parsed.errors).toEqual([]);
    const template = parsed.template!;
    expect(template.nodes.length).toBeGreaterThan(Object.keys(PIPELINE_EDGES_BY_NODE).length);

    const docOnlyRecipes: Array<{ nodeId: string; kind: string; recipe: string; call?: string }> = [];
    const handlerNodes: string[] = [];
    const callNodes: string[] = [];

    for (const node of template.nodes) {
      if (node.kind === 'subgraph') {
        if (!node.call || node.recipe !== 'none') {
          docOnlyRecipes.push({ nodeId: node.nodeId, kind: node.kind, recipe: node.recipe, call: node.call });
        } else {
          callNodes.push(`${node.nodeId}->${node.call}`);
        }
      } else if (node.recipe.startsWith('handler:') && node.recipe.slice('handler:'.length).trim().length > 0) {
        handlerNodes.push(`${node.nodeId}->${node.recipe}`);
      } else {
        docOnlyRecipes.push({ nodeId: node.nodeId, kind: node.kind, recipe: node.recipe });
      }
    }

    expect(docOnlyRecipes).toEqual([]);
    expect(callNodes.sort()).toEqual([
      'cell-review->cell-review@1',
      'post-impl->post-impl@1',
      'pre-impl->pre-impl@1',
      'recover->recover@1',
    ]);
    expect(handlerNodes).toHaveLength(template.nodes.length - callNodes.length);

    // Core 8 pipeline nodes match graphs/self-implement/si-pipeline.yaml (`handler:si-<node>`).
    const siDoc = parseYaml(readFileSync(SI_PIPELINE_PATH, 'utf8')) as {
      nodes: Array<{ node_id: string; recipe: string }>;
    };
    for (const nodeId of Object.keys(PIPELINE_EDGES_BY_NODE)) {
      const siRecipe = siDoc.nodes.find((n) => n.node_id === nodeId)?.recipe;
      const loopRecipe = template.nodes.find((n) => n.nodeId === nodeId)?.recipe;
      expect(loopRecipe).toBe(siRecipe);
      expect(loopRecipe).toBe(`handler:si-${nodeId}`);
    }

    // Catalog inspection reports 0 legacy unknown-role issues.
    const catalog = loadNodeCatalog();
    expect(inspectRecipesAgainstCatalog(template, catalog)).toEqual([]);
  });

  test('runGraph executes every declared handler: recipe of graphs/implement-loop.yaml end-to-end', async () => {
    const root = mkdtempSync(join(tmpdir(), 'implement-loop-handlers-'));
    try {
      const rawDoc = parseYaml(readFileSync(IMPLEMENT_LOOP_PATH, 'utf8')) as {
        nodes: Array<Record<string, unknown> & { node_id: string; kind: string; recipe: string }>;
      };
      const handlerNodes = rawDoc.nodes.filter((n) => n.kind !== 'subgraph');
      const expectedHandlers = handlerNodes.map((n) => n.recipe.slice('handler:'.length));
      // Build a runnable chain preserving every non-subgraph node's exact id/kind/recipe from graphs/implement-loop.yaml.
      const linearEdges = handlerNodes.map((node, idx) => ({
        from: node.node_id,
        to: idx + 1 < handlerNodes.length ? handlerNodes[idx + 1]!.node_id : 'done',
      }));
      const runnableDoc = {
        graph_id: 'implement-loop-handlers',
        version: 1,
        entry_node: handlerNodes[0]!.node_id,
        terminal_nodes: ['done'],
        nodes: [
          ...handlerNodes.map((n) => ({
            node_id: n.node_id,
            kind: n.kind,
            recipe: n.recipe,
            max_visits: 1,
          })),
          { node_id: 'done', kind: 'observe', recipe: 'none', max_visits: 1 },
        ],
        edges: linearEdges,
      };
      const runnablePath = join(root, 'implement-loop-handlers.yaml');
      writeFileSync(runnablePath, stringifyYaml(runnableDoc), 'utf8');
      writeFileSync(join(root, 'recipes.yaml'), '{}\n', 'utf8');

      const visited: string[] = [];
      const handlers: Record<string, InProcessHandlerRegistry[string]> = {};
      for (const id of expectedHandlers) {
        handlers[id] = async () => {
          visited.push(id);
          return { ok: true, outcome: 'pass', outputs: { handler: id } };
        };
      }

      const state = await runGraph(runnablePath, {
        runId: 'implement-loop-handlers-e2e',
        quiet: true,
        input: {
          ask_text: 'synthetic',
          goal: 'synthetic',
          worktree: root,
          branch: 'sim',
        },
        deps: {
          root,
          inProcessHandlers: handlers,
          processStartMs: (pid) => (pid === process.pid ? 1 : null),
        },
      });

      expect(state.status).toBe('done');
      expect(visited).toEqual(expectedHandlers);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
