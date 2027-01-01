import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkWeaveFiles, operationsGraphFiles, weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { rollbackOperationsGraphsFromWeave, switchOperationsGraphsToWeave } from '../../../graph-runner/graph-publish.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { expectedSceneKeys, packScenesWithoutExpect } from '../pack-expect-check.js';
import { simWorldScenarios as integrityScenarios } from './weave-port-switch.js';

function graphSource(id: string): string {
  return [
    'apiVersion: elanous.dev/graph/v2',
    `graph: { id: ${id}, version: 1.0.0, layer: flow, purpose: weave port switch }`,
    'entry: first',
    'nodes:',
    '  - { id: first, type: agent, recipe: approval, max_visits: 1 }',
    '  - { id: done, type: gate }',
    'edges: [{ from: first, on: outcome, map: { ok: done, fail: done } }]',
    'terminal: [done]',
    '',
  ].join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-WEAVE-PORT-SWITCH',
  title: 'The shipped path moves and restores the fleet while runs keep their starting form',
  async run(ctx) {
    const baseline = await integrityScenarios[0]!.run(ctx);
    if (!baseline.ok) return baseline;

    const switchRoot = join(ctx.universeRoot, 'switch');
    const inventory = join(switchRoot, 'operations');
    mkdirSync(inventory, { recursive: true });
    const graphA = join(inventory, 'alpha.yaml');
    const graphB = join(inventory, 'bravo.yaml');
    writeFileSync(join(inventory, 'recipes.yaml'), 'first:\n  command: wait\n');
    writeFileSync(graphA, graphSource('weave-port-alpha'));
    writeFileSync(graphB, graphSource('weave-port-bravo'));

    const gateRows = checkWeaveFiles(operationsGraphFiles([inventory]), { classifyNonGraphs: true, trustedRecipes: true });
    if (!gateRows.every(row => row.status === 'same')) {
      return simWorldFailure('whole-sim gate was not green', JSON.stringify(gateRows));
    }

    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    let releaseRun!: () => void;
    const release = new Promise<void>(resolve => { releaseRun = resolve; });
    const runGraphFile = 'graphs/weave-words-and-our-recipes/graph.yaml';
    const beforeRunSource = readFileSync(runGraphFile, 'utf8');
    const running = runGraph(runGraphFile, {
      runId: 'weave-port-pre-switch',
      quiet: true,
      madeByUs: true,
      deps: {
        root: join(switchRoot, 'runs'),
        runBash: async () => {
          markStarted();
          await release;
          return { stdout: JSON.stringify({ outcome: 'ok' }), stderr: '', exitCode: 0 };
        },
      },
    });
    await started;

    const switched = switchOperationsGraphsToWeave({
      files: operationsGraphFiles([inventory]),
      check: files => checkWeaveFiles(files, { classifyNonGraphs: true, trustedRecipes: true }).map(row => ({ ...row })),
      convert: file => weaveFromOldForm(readFileSync(file, 'utf8')).text,
      root: switchRoot,
    });
    if (!switched.ok || existsSync(graphA) || existsSync(graphB)
      || !existsSync(join(inventory, 'alpha.weave.yaml')) || !existsSync(join(inventory, 'bravo.weave.yaml'))) {
      return simWorldFailure('fleet switch did not move every operations graph', JSON.stringify(switched));
    }

    const rolledBack = rollbackOperationsGraphsFromWeave({ root: switchRoot });
    if (!rolledBack.ok || !existsSync(graphA) || !existsSync(graphB)
      || existsSync(join(inventory, 'alpha.weave.yaml')) || existsSync(join(inventory, 'bravo.weave.yaml'))) {
      return simWorldFailure('fleet rollback did not restore every old graph', JSON.stringify(rolledBack));
    }

    releaseRun();
    const finished = await running;
    const expectedHash = createHash('sha256').update(beforeRunSource, 'utf8').digest('hex');
    if (finished.status !== 'done' || finished.graphSnapshot?.graphSha !== expectedHash) {
      return simWorldFailure('pre-switch run did not finish on its starting form', JSON.stringify({ status: finished.status, snapshot: finished.graphSnapshot }));
    }
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-65072-PROOF',
  title: 'The fleet switch works and its scene has an expectation',
  async run(ctx) {
    const worlds = 'src/ux-sim/worlds';
    const pack = join(worlds, 'packs/fleet/promise-kept-weave-port-switch.yaml');
    const key = 'fleet/PROMISE-KEPT-WEAVE-PORT-SWITCH';
    const keys = expectedSceneKeys(join(worlds, 'expect'));
    const shipped = packScenesWithoutExpect([pack], keys);
    const missing = packScenesWithoutExpect([pack], new Set([...keys].filter(entry => entry !== key)));
    if (shipped.length !== 0 || missing.length !== 1 || !missing[0]?.includes(`${key} (`)) {
      return simWorldFailure('Fleet scene expectation check failed', JSON.stringify({ shipped, missing }));
    }
    const fleetRoot = join(ctx.universeRoot, 'fleet');
    mkdirSync(fleetRoot, { recursive: true });
    return simWorldScenarios[0]!.run({ ...ctx, universeRoot: fleetRoot });
  },
}];
