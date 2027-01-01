// IMPLEMENT-LOOP-RECIPES-HANDLERS (0.4.4 · W4 4e):
// Verifies graphs/implement-loop.yaml has 0 documentation-only recipes:
//   - every non-subgraph node declares an executable `handler:<id>` recipe (31 nodes)
//   - every subgraph node declares `call: <unit>@<v>` with `recipe: none` (4 nodes)
//   - validateUnitCalls passes on the real graphs/implement-loop.yaml against graphs/units & graphs/review
//   - core pipeline nodes match graphs/units/si-pipeline/si-pipeline.yaml (`handler:si-<node>`)
//   - catalog inspection reports 0 legacy unknown-role issues
//   - real product handlers execute end-to-end via runGraph():
//       1) driveSiPipeline(engine='graph') on graphs/units/si-pipeline/si-pipeline.yaml (handler:si-*)
//       2) real unit YAMLs graphs/review/{cell-review,pre-impl,post-impl}.yaml with createDevReviewHandlers
//       3) real preLaunchGate (handler:pre-launch-gate) and admitLandingMerge (handler:landing-freeze-admission)
import { describe, expect, test } from 'bun:test';
import { oldFormText, readGraphFile } from '../graph-v2/graph-document.js';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { preLaunchGate } from '../execution-loop/launch-gate.js';
import { requireInProcessHandler, type InProcessHandlerRegistry } from '../graph-runner/in-process-registry.js';
import { runGraph, validateUnitCalls } from '../graph-runner/runner.js';
import { createDevReviewHandlers, defaultDevReviewPolicy, type DevReviewLedgerRow, type DevReviewPorts } from '../kit/dev-review/index.js';
import { admitLandingMerge } from './frozen-merges.js';
import { inspectRecipesAgainstCatalog, loadNodeCatalog } from './graph-catalog.js';
import { parseGraphTemplateYaml } from './graph-yaml.js';
import { PIPELINE_EDGES_BY_NODE } from './pipeline-shape.js';
import { driveSiPipeline } from './stages/si-engine.js';

const REPO = resolve(import.meta.dir, '../..');
const IMPLEMENT_LOOP_PATH = join(REPO, 'graphs/implement-loop.yaml');
const SI_PIPELINE_PATH = join(REPO, 'graphs/units/si-pipeline/si-pipeline.yaml');
const REVIEW_UNIT_PATH = (unit: 'cell-review' | 'pre-impl' | 'post-impl') =>
  join(REPO, 'graphs/review', `${unit}.yaml`);

describe('IMPLEMENT-LOOP-RECIPES-HANDLERS (W4 4e)', () => {
  test('graphs/implement-loop.yaml has 0 doc-only recipes and validates all 4 real subgraph unit calls', () => {
    const source = oldFormText(readFileSync(IMPLEMENT_LOOP_PATH, 'utf8'), IMPLEMENT_LOOP_PATH);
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
      'prove-impl->prove-impl@1',
      'recover->recover@1',
    ]);
    expect(handlerNodes).toHaveLength(template.nodes.length - callNodes.length);

    // Every declared subgraph call (`recover@1`, `cell-review@1`, `pre-impl@1`, `post-impl@1`, `prove-impl@1`) validates cleanly against disk units.
    const units = validateUnitCalls(template, IMPLEMENT_LOOP_PATH);
    expect([...units.keys()].sort()).toEqual(['cell-review', 'post-impl', 'pre-impl', 'prove-impl', 'recover']);

    // Core 8 pipeline nodes match graphs/units/si-pipeline/si-pipeline.yaml (`handler:si-<node>`).
    const siDoc = readGraphFile(SI_PIPELINE_PATH) as {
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

  test('driveSiPipeline(engine=graph) runs real handler:si-* nodes on si-pipeline.yaml and persists run ledger', async () => {
    const root = mkdtempSync(join(tmpdir(), 'implement-loop-si-real-'));
    try {
      const visited: string[] = [];
      let gateCount = 0;
      let graphRunId = '';
      const landResult = { ok: true, stage: 'merged', node: 'merge', outcome: 'merged', merged: true } as const;

      const out = await driveSiPipeline({
        runId: 'w4-4e-si-real-1',
        graphStateRoot: root,
        graphPath: SI_PIPELINE_PATH,
        hasMainSync: () => true,
        onGraphRunId: (id) => { graphRunId = id; },
        reworkStep: async () => {
          visited.push('rework');
          return 'implement';
        },
        implementStep: async () => {
          visited.push('implement');
          return 'gate';
        },
        gateStep: async () => {
          gateCount += 1;
          visited.push(`gate-${gateCount}`);
          return gateCount === 1 ? 'rework' : 'review';
        },
        reviewStep: async () => {
          visited.push('review');
          return 'land';
        },
        enterLandPhase: () => ({
          mainSyncStep: async () => {
            visited.push('main-sync');
            return 'regate';
          },
          regateStep: async () => {
            visited.push('regate');
            return 'open-pr';
          },
          openPrStep: async () => {
            visited.push('open-pr');
            return 'merge';
          },
          mergeStep: async () => {
            visited.push('merge');
            return 'merged';
          },
          getLandResult: () => landResult,
        }),
        getIterationResult: () => undefined,
      });

      expect(out.ok).toBe(true);
      expect(out.engine).toBe('graph');
      expect(out.graphRunId).toBe(graphRunId);
      expect(visited).toEqual(['rework', 'implement', 'gate-1', 'rework', 'implement', 'gate-2', 'review', 'main-sync', 'regate', 'open-pr', 'merge']);

      const ledgerPath = join(root, 'graph-runs', 'si-pipeline', `${graphRunId}.json`);
      expect(existsSync(ledgerPath)).toBe(true);
      const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8')) as { graphId: string; status: string; path: string[] };
      expect(ledger.graphId).toBe('si-pipeline');
      expect(ledger.status).toBe('done');
      expect(ledger.path).toEqual(['implement', 'gate', 'decide-recovery', 'rework', 'implement', 'gate', 'review', 'main-sync', 'regate', 'open-pr', 'merge', 'merged']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('real review call: subgraphs and real gate/freeze product handlers execute under runGraph', async () => {
    const root = mkdtempSync(join(tmpdir(), 'implement-loop-units-real-'));
    try {
      const ledgerRows: DevReviewLedgerRow[] = [];
      const ports: DevReviewPorts = {
        now: () => new Date('2026-12-02T05:00:00.000Z'),
        write: false,
        writeCriterion: () => false,
        commentPr: () => false,
        appendEvidence: () => false,
        record: (row) => { ledgerRows.push(row); },
      };
      const devHandlers = createDevReviewHandlers({
        ports,
        policy: defaultDevReviewPolicy,
        decompose: async () => ({
          trusted: true,
          requirements: [{ id: 'R1', text: '문서용 recipe 0', classification: 'must' }],
        }),
        judge: async () => ({
          trusted: true,
          policyVersion: '1',
          requirements: [{ id: 'R1', classification: 'must', fulfilled: true, evidenceIds: ['PR-41185'], reason: 'verified' }],
        }),
      });

      // 1. Real cell-review@1 unit YAML with real createDevReviewHandlers
      const cellReviewState = await runGraph(REVIEW_UNIT_PATH('cell-review'), {
        runId: 'w4-4e-cell-review',
        quiet: true,
        input: {
          cell: {
            id: 'IMPLEMENT-LOOP-RECIPES-HANDLERS',
            title: 'W4 4e',
            doneCriterion: '판정식: 시험 우주에서 검증 · 필수: 문서용 recipe 0 · 실패 경로: 누락 거부',
          },
          version: '0.4.4',
        },
        deps: { root, inProcessHandlers: devHandlers },
      });
      expect(cellReviewState.status).toBe('done');
      expect(cellReviewState.path.at(-1)).toBe('pass');

      // 2. Real pre-impl@1 unit YAML with real createDevReviewHandlers
      const preImplState = await runGraph(REVIEW_UNIT_PATH('pre-impl'), {
        runId: 'w4-4e-pre-impl',
        quiet: true,
        input: {
          cell: 'IMPLEMENT-LOOP-RECIPES-HANDLERS',
          requirements: [{ id: 'R1', text: '문서용 recipe 0', classification: 'must' }],
        },
        deps: { root, inProcessHandlers: devHandlers },
      });
      expect(preImplState.status).toBe('done');
      expect(preImplState.path.at(-1)).toBe('core');

      // 3. Real post-impl@1 unit YAML with real createDevReviewHandlers
      const postImplState = await runGraph(REVIEW_UNIT_PATH('post-impl'), {
        runId: 'w4-4e-post-impl',
        quiet: true,
        input: {
          cell: 'IMPLEMENT-LOOP-RECIPES-HANDLERS',
          criterion: '문서용 recipe 0',
          pr: 41185,
          head: 'b2f4216c99cb151d4a96253dcac79261eb14564f',
          facts: { pr: 41185, merged: true, files: ['graphs/implement-loop.yaml'] },
        },
        deps: { root, inProcessHandlers: devHandlers },
      });
      expect(postImplState.status).toBe('done');
      expect(postImplState.path.at(-1)).toBe('clean');
      expect(ledgerRows.map((r) => r.unit)).toEqual(['cell-review', 'pre-impl', 'post-impl']);

      // 4. Real preLaunchGate (handler:pre-launch-gate) and real admitLandingMerge (handler:landing-freeze-admission)
      const freezeRoot = join(root, 'freeze-root');
      const gateHandlers: InProcessHandlerRegistry = {
        'pre-launch-gate': (ctx) => {
          const inp = ctx.input as { goalId: string };
          const d = preLaunchGate({ goalId: inp.goalId, budget: { action: 'proceed', reasons: [] } }, { activeRuns: () => [] });
          return { ok: d.action === 'proceed', outcome: d.action === 'proceed' ? 'pass' : 'refuse', result: d };
        },
        'landing-freeze-admission': () => {
          const admission = admitLandingMerge(null, freezeRoot, {}, { prNumber: 41185, repoRoot: root }, { prodFreezeRoot: join(root, 'host-freeze-root') });
          if (admission.kind === 'merge') admission.end(false);
          return { ok: admission.kind === 'merge', outcome: admission.kind === 'merge' ? 'open' : 'frozen', result: { kind: admission.kind } };
        },
      };

      const gateGraphPath = join(root, 'gate-freeze-real.yaml');
      writeFileSync(gateGraphPath, stringifyYaml({
        graph_id: 'w4-4e-real-gate-freeze',
        version: 1,
        entry_node: 'launch-gate',
        terminal_nodes: ['done'],
        nodes: [
          { node_id: 'launch-gate', kind: 'gate', recipe: 'handler:pre-launch-gate', max_visits: 1 },
          { node_id: 'freeze-check', kind: 'gate', recipe: 'handler:landing-freeze-admission', max_visits: 1 },
          { node_id: 'done', kind: 'observe', recipe: 'none', max_visits: 1 },
        ],
        edges: [
          { from: 'launch-gate', on: 'outcome', map: { pass: 'freeze-check', refuse: 'done' } },
          { from: 'freeze-check', on: 'outcome', map: { open: 'done', frozen: 'done' } },
        ],
      }), 'utf8');
      writeFileSync(join(root, 'recipes.yaml'), '{}\n', 'utf8');

      const gateFreezeState = await runGraph(gateGraphPath, {
        runId: 'w4-4e-gate-freeze-open',
        quiet: true,
        input: { goalId: 'goal-w4-4e' },
        deps: { root, inProcessHandlers: gateHandlers },
      });
      expect(gateFreezeState.status).toBe('done');
      expect(gateFreezeState.path).toEqual(['launch-gate', 'freeze-check', 'done']);
      const freezeNodeRaw = gateFreezeState.nodes.find((n) => n.nodeId === 'freeze-check')?.output;
      const freezeNodeOut = (typeof freezeNodeRaw === 'string' ? JSON.parse(freezeNodeRaw) : freezeNodeRaw) as { result?: { kind?: string } } | undefined;
      expect(freezeNodeOut?.result?.kind).toBe('merge');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('fails closed on missing handler: implementation and flags bare doc-only recipes', () => {
    expect(() => requireInProcessHandler('handler:missing-handler', 'implement', {})).toThrow(
      'unknown in-process handler for implement: missing-handler',
    );
    const parsed = parseGraphTemplateYaml(stringifyYaml({
      graph_id: 'doc-only-check',
      version: 1,
      entry_node: 'step',
      terminal_nodes: ['step'],
      nodes: [{ node_id: 'step', kind: 'agent', recipe: 'bare-doc-only-recipe', max_visits: 1 }],
      edges: [],
    }), 'doc-only-check.yaml');
    expect(parsed.errors).toEqual([]);
    const issues = inspectRecipesAgainstCatalog(parsed.template!, loadNodeCatalog());
    expect(issues).toEqual([{ nodeId: 'step', recipe: 'bare-doc-only-recipe', problem: 'unknown-role' }]);
  });

  test('failure path: graph file read failure is observed, not silently passed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'implement-loop-read-fail-'));
    try {
      const missing = join(root, 'implement-loop.yaml');
      expect(() => readFileSync(missing, 'utf8')).toThrow(/ENOENT/);
      let err: unknown;
      try {
        await runGraph(missing, { runId: 'w4-4e-read-fail', quiet: true, input: {}, deps: { root } });
      } catch (e) {
        err = e;
      }
      expect(err).toBeDefined();
      expect(String(err)).toMatch(/ENOENT|not found|no such file/i);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('failure path: run-ledger write failure is observed, not silently passed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'implement-loop-write-fail-'));
    try {
      // A plain file where the state root directory should be: every ledger mkdir/write under it fails (ENOTDIR), even as root.
      const blockedRoot = join(root, 'state-root-is-a-file');
      writeFileSync(blockedRoot, 'not a directory\n', 'utf8');
      let err: unknown;
      let status: string | undefined;
      try {
        const state = await driveSiPipeline({
          runId: 'w4-4e-write-fail',
          graphStateRoot: blockedRoot,
          graphPath: SI_PIPELINE_PATH,
          hasMainSync: () => true,
          reworkStep: async () => 'implement',
          implementStep: async () => 'gate',
          gateStep: async () => 'review',
          reviewStep: async () => 'land',
          enterLandPhase: () => ({
            mainSyncStep: async () => 'regate',
            regateStep: async () => 'open-pr',
            openPrStep: async () => 'merge',
            mergeStep: async () => 'merged',
            getLandResult: () => ({ ok: true, stage: 'merged', node: 'merge', outcome: 'merged', merged: true }),
          }),
          getIterationResult: () => undefined,
        });
        status = state.ok ? 'ok' : 'failed';
      } catch (e) {
        err = e;
      }
      expect(status).not.toBe('ok');
      expect(err ?? status).toBeDefined();
      if (err) expect(String(err)).toMatch(/ENOTDIR|EEXIST|EACCES|not a directory/i);
      expect(existsSync(join(blockedRoot, 'graph-runs'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
