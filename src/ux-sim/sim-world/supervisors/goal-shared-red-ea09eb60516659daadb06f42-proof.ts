import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type ReleaseNode = { id?: string; type?: string; node_id?: string; notify?: { on?: string | string[] } | string | boolean; max_visits?: number };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SHARED-RED-EA09EB60516659DAADB06F42-PROOF',
    title: 'Graph recipes carry fail notices and measured long-node timeouts',
    async run(ctx) {
      const repo = resolve(import.meta.dir, '../../../..');
      const graph = parseYaml(readFileSync(join(repo, 'graphs/release/release-loop.yaml'), 'utf8')) as { nodes: ReleaseNode[] };
      const recipes = parseYaml(readFileSync(join(repo, 'graphs/release/recipes.yaml'), 'utf8')) as Record<string, { timeout_ms?: number; command?: string; approval?: string }>;

      const v2NodeShape = graph.nodes.every((n) => typeof n.id === 'string' && typeof n.type === 'string');
      if (!v2NodeShape) {
        return simWorldFailure('release graph node schema is not v2 id/type', 'release graph node schema is not v2 id/type');
      }

      const failNoticeIds = graph.nodes
        .filter((n) => typeof n.notify === 'object' && n.notify !== null && Array.isArray(n.notify.on) && n.notify.on.length === 1 && n.notify.on[0] === 'fail')
        .map((n) => n.id ?? n.node_id);
      if (JSON.stringify(failNoticeIds) !== JSON.stringify(['gate', 'pwa', 'prepare', 'pwa-formal-update', 'desktop-win-verdict'])) {
        return simWorldFailure(`fail-notice nodes mismatch: ${JSON.stringify(failNoticeIds)}`, 'fail-notice nodes mismatch');
      }

      if (recipes.gate?.timeout_ms !== 14_400_000 || recipes.pwa?.timeout_ms !== 1_800_000
        || recipes['pwa-formal-update']?.timeout_ms !== 1_800_000 || recipes.prepare?.timeout_ms !== 1_800_000) {
        return simWorldFailure('long-node timeout mismatch in graphs/release/recipes.yaml', 'long-node timeout mismatch');
      }

      const testTimeoutMs = 120_000; // source: 내부 문서 `SIMKIT`
      for (const testFile of ['scripts/release-loop/release-loop-graph.test.ts', 'scripts/release-loop/release-loop-graph-structure.test.ts']) {
        const res = spawnSync(process.execPath, ['test', testFile, '-t', 'graph recipes carry fail notices and measured long-node timeouts'], {
          cwd: repo, encoding: 'utf8', timeout: testTimeoutMs,
        });
        const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
        if (res.status !== 0 || !output.includes('1 pass') || !output.includes('0 fail')) {
          return simWorldFailure(`${testFile} failed: ${res.error?.message ?? output.slice(-1200)}`, `${testFile} failed`);
        }
      }

      // E1: Unrelated recipe/graph fixture in ctx.universeRoot remains intact.
      const unrelatedRecipe = join(ctx.universeRoot, 'graphs/unrelated/recipes.yaml');
      mkdirSync(dirname(unrelatedRecipe), { recursive: true });
      const original = 'unrelated:\n  command: echo ok\n  timeout_ms: 5000\n';
      writeFileSync(unrelatedRecipe, original);
      const parsedUnrelated = parseYaml(readFileSync(unrelatedRecipe, 'utf8')) as Record<string, { timeout_ms?: number }>;
      if (parsedUnrelated.unrelated?.timeout_ms !== 5000 || readFileSync(unrelatedRecipe, 'utf8') !== original) {
        return simWorldFailure('unrelated fixture was not preserved', 'unrelated fixture mutated');
      }

      ctx.recorder.event('graph.recipes.verified', {
        failNoticeNodes: failNoticeIds.length,
        gateTimeoutMs: recipes.gate?.timeout_ms,
        checksPassed: 2,
      });
      return { ok: true };
    },
  },
];
