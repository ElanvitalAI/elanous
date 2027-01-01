// C1 only: this scene does not measure release recovery or the full regression inventory.
import { deepStrictEqual, strictEqual } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gateShardRecipeIdentityAtCommit } from '../../../../scripts/release-loop/gate-baseline-receipt.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-ROAD-READS-THE-GRAPH-AS-IT-IS-REST-OPEN',
  title: 'Release gate identity reads both graph formats',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'gate-identity');
    mkdirSync(join(repo, 'graphs/release'), { recursive: true });
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(`fixture git failed: ${result.stderr}`);
      return result.stdout.trim();
    };
    try {
      git('init', '-q');
      git('config', 'user.name', 'Sim');
      git('config', 'user.email', 'sim@example.invalid');
      // source: graphs/release/recipes.yaml — a concrete timeout in the synthetic recipe.
      writeFileSync(join(repo, 'graphs/release/recipes.yaml'), "gate:\n  command: 'bun gate.ts'\n  timeout_ms: 600000\n");
      const graph = join(repo, 'graphs/release/release-loop.yaml');
      writeFileSync(graph, 'nodes:\n  - { node_id: gate, kind: gate, recipe: gate }\n');
      git('add', '.'); git('commit', '-qm', 'old fixture');
      const oldCommit = git('rev-parse', 'HEAD');
      writeFileSync(graph, 'nodes:\n  - { id: gate, type: gate, recipe: gate }\n');
      git('add', '.'); git('commit', '-qm', 'new fixture');
      const newCommit = git('rev-parse', 'HEAD');
      deepStrictEqual(gateShardRecipeIdentityAtCommit(repo, oldCommit), {
        graphEntry: '- { node_id: gate, kind: gate, recipe: gate }', recipeCommand: 'bun gate.ts', recipeTimeoutMs: 600000,
      });
      deepStrictEqual(gateShardRecipeIdentityAtCommit(repo, newCommit), {
        graphEntry: '- { id: gate, type: gate, recipe: gate }', recipeCommand: 'bun gate.ts', recipeTimeoutMs: 600000,
      });
      strictEqual(gateShardRecipeIdentityAtCommit(repo, 'missing'), null);
      const shipped = join(import.meta.dir, '../../../../graphs/release/release-loop.yaml');
      const historical = join(import.meta.dir, '../../../../scripts/release-loop/fixtures/release-loop-before-62749.yaml');
      const shippedRecipes = join(import.meta.dir, '../../../../graphs/release/recipes.yaml');
      writeFileSync(join(repo, 'graphs/release/recipes.yaml'), readFileSync(shippedRecipes));
      writeFileSync(graph, readFileSync(historical));
      git('add', '.'); git('commit', '-qm', 'historical release graph');
      const historicalIdentity = gateShardRecipeIdentityAtCommit(repo, git('rev-parse', 'HEAD'));
      strictEqual(historicalIdentity?.recipeCommand, 'bun scripts/release-loop/gate-node.ts --json');
      // source: graphs/release/recipes.yaml — the shipped gate timeout.
      strictEqual(historicalIdentity?.recipeTimeoutMs, 14400000);
      strictEqual(historicalIdentity?.graphEntry?.includes('node_id: gate,'), true);
      writeFileSync(graph, readFileSync(shipped));
      git('add', '.'); git('commit', '-qm', 'current release graph');
      const currentIdentity = gateShardRecipeIdentityAtCommit(repo, git('rev-parse', 'HEAD'));
      strictEqual(currentIdentity?.graphEntry, "- { id: gate, type: gate, recipe: 'cmd:gate', max_visits: 4, notify: { on: [ fail ] } }");
      strictEqual(currentIdentity?.recipeCommand, 'bun scripts/release-loop/gate-node.ts --json');
      // source: graphs/release/recipes.yaml — the shipped gate timeout.
      strictEqual(currentIdentity?.recipeTimeoutMs, 14400000);
      const parsed = parseGraphTemplateYaml(readFileSync(shipped, 'utf8'), shipped);
      deepStrictEqual(parsed.errors, []);
      const visits = new Map(parsed.template?.nodes.map(node => [node.nodeId, node.maxVisits]));
      strictEqual(visits.get('gate'), 4);
      strictEqual(visits.get('cloud-leave-ok'), 4);
      strictEqual(visits.get('gate-triage'), 3);
      ctx.recorder.event('gate-identity.formats', { old: 'matched', current: 'matched' });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    }
  },
}];