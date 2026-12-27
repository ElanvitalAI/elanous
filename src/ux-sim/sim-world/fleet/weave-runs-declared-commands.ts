import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseAllDocuments, stringify } from 'yaml';
import { operationsGraphFiles, weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { recipesFor, resolveNodeRecipe } from '../../../graph-runner/runner/handler-call.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { graphDocument } from '../../../graph-v2/graph-document.js';
import { parseTabUtilizationPolicy } from '../../../graph-v2/tab-utilization-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-RUNS-DECLARED-COMMANDS',
  title: 'Declared weave commands execute and hidden commands are refused',
  async run(ctx) {
    const file = resolve('graphs/weave-words-and-our-recipes/graph.yaml');
    const source = readFileSync(file, 'utf8');
    const run = await runGraph(file, { input: { syntheticLock: { occupied: false } }, deps: { root: ctx.universeRoot } });
    const command = run.nodes.find(node => String(node.output).includes('weave-command-ran'));
    // The runner lowers the shipped weave and dispatches its declared sidecar command. Only the process boundary is faked.
    const exits = [];
    for (const exitCode of [0, 7]) {
      const calls: string[] = [];
      const result = await runGraph(file, { input: { syntheticLock: { occupied: false } }, deps: {
        root: ctx.universeRoot,
        runBash: async body => { calls.push(body); return { stdout: 'fake-command-result', stderr: '', exitCode }; },
      } });
      const node = result.nodes.find(item => item.output === 'fake-command-result');
      exits.push({ status: result.status, exit: node?.exit, ok: node?.ok, calls });
    }
    // Inventory all legacy command nodes, isolating the command-bearing fields from unrelated graph concepts.
    // Compare the actual lowering and sidecar resolution to the old node and catalog, never a generated answer.
    let rosterNodes = 0, rosterPreserved = 0, declared = 0, declarationPreserved = 0;
    let fullNodes = 0, fullPreserved = 0, fullLowered = 0, fullRefused = 0;
    const fullRefusals: string[] = [];
    const rosterFailures: string[] = [];
    for (const path of operationsGraphFiles([resolve('graphs'), resolve('plugins')])) {
      let text: string;
      try { text = readFileSync(path, 'utf8'); } catch (error) { rosterFailures.push(`${path}: ${String(error)}`); continue; }
      if (!/recipe\s*:\s*['"]?cmd:/.test(text)) continue;
      for (const document of parseAllDocuments(text)) {
        if (document.errors.length) { rosterFailures.push(`${path}: invalid YAML`); continue; }
        const graph = document.toJS() as { apiVersion?: string; nodes?: Array<{ node_id?: string; kind?: string; recipe?: string; input?: unknown }> } | null;
        if (!graph || graph.apiVersion || !Array.isArray(graph.nodes)) continue;
        const commandNodes = graph.nodes.filter(node => typeof node?.recipe === 'string' && node.recipe.startsWith('cmd:'));
        if (commandNodes.length) {
          const full = lowerGraphV2(weaveFromOldForm(stringify(graph)).text, { trustedRecipes: true, warnUnknownWords: true });
          fullNodes += commandNodes.length;
          if (!full.template || full.errors.length) {
            fullRefused += commandNodes.length;
            fullRefusals.push(`${path}: ${full.errors.map(issue => `${issue.path}: ${issue.message}`).join('; ')}`);
          } else {
            fullLowered += commandNodes.length;
            for (const node of commandNodes) {
              const actual = full.template.nodes.find(item => item.nodeId === node.node_id);
              const originalInput = node.input && typeof node.input === 'object' && !Array.isArray(node.input) ? node.input as Record<string, unknown> : {};
              const actualInput = actual?.input && typeof actual.input === 'object' ? actual.input as Record<string, unknown> : {};
              if (actual?.recipe === node.recipe && Object.entries(originalInput).every(([key, value]) => JSON.stringify(actualInput[key]) === JSON.stringify(value))) fullPreserved++;
              else rosterFailures.push(`${path}: full graph changed ${node.node_id ?? 'missing node id'}`);
            }
          }
        }
        for (const node of graph.nodes) {
          if (typeof node?.recipe !== 'string' || !node.recipe.startsWith('cmd:')) continue;
          rosterNodes++;
          const workId = 'work', graphId = 'probe';
          const old = stringify({ graph_id: graphId, version: 1, entry_node: workId, terminal_nodes: ['done'],
            nodes: [{ node_id: workId, kind: node.kind, recipe: node.recipe, ...(node.input === undefined ? {} : { input: node.input }) }],
            edges: [{ from: workId, to: 'done' }] });
          const converted = weaveFromOldForm(old);
          const result = lowerGraphV2(converted.text, { trustedRecipes: true });
          const loweredNode = result.template?.nodes.find(item => item.nodeId === workId);
          if (result.errors.length === 0 && loweredNode?.recipe === node.recipe && JSON.stringify(loweredNode.input ?? {}) === JSON.stringify(node.input ?? {})) rosterPreserved++;
          else rosterFailures.push(`${path}: ${node.node_id ?? 'missing node id'}`);
          const sidecar = join(dirname(path), 'recipes.yaml');
          const catalog = existsSync(sidecar) ? recipesFor(path, readFileSync(sidecar, 'utf8')) : {};
          const entry = catalog[node.recipe.slice(4)];
          if (entry && 'command' in entry && !('approval' in entry) && typeof entry.command === 'string') {
            declared++;
            const resolved = loweredNode && resolveNodeRecipe(loweredNode, catalog, new Set()).command;
            if (resolved?.command === entry.command) declarationPreserved++;
            else rosterFailures.push(`${path}: command declaration changed`);
          }
        }
      }
    }
    const landSource = readFileSync(resolve('graphs/units/land/land.yaml'), 'utf8');
    const landWeave = weaveFromOldForm(landSource).text;
    const land = lowerGraphV2(landWeave, { trustedRecipes: true });
    const invalidLand = lowerGraphV2(landWeave.replace('waitsForBatch: false', 'waitsForBatch: true'), { trustedRecipes: true });
    const foreignLand = lowerGraphV2(landWeave);
    const tabPath = resolve('graphs/ops/tab-utilization.yaml');
    const tabWeave = weaveFromOldForm(readFileSync(tabPath, 'utf8')).text;
    const tab = lowerGraphV2(tabWeave, { trustedRecipes: true });
    const tabOldForm = graphDocument(tabWeave, tabPath, { justToShow: true }) as { policy: unknown };
    const tabReader = parseTabUtilizationPolicy(tabOldForm.policy);
    const invalidTab = lowerGraphV2(tabWeave.replace('max_context_percent: 80', 'max_context_percent: 101'), { trustedRecipes: true });
    const extraTab = lowerGraphV2(tabWeave.replace('max_context_percent: 80', 'max_context_percent: 80\n  forbid: [send]'), { trustedRecipes: true });
    const foreignTab = lowerGraphV2(tabWeave);
    // A shipped graph with one declared and one missing recipe must be refused before either dispatch.
    const missingFile = resolve('graphs/weave-undeclared-command-probe/graph.yaml');
    const dispatched: string[] = [];
    let missingError = '';
    try {
      await runGraph(missingFile, { deps: { root: ctx.universeRoot, runBash: async body => {
        dispatched.push(body); return { stdout: '', stderr: '', exitCode: 0 };
      } } });
    } catch (error) { missingError = error instanceof Error ? error.message : String(error); }
    const lowered = lowerGraphV2(source, { trustedRecipes: true });
    const hidden = lowerGraphV2(source.replace('    recipe: cmd:echo', '    ext: { vendor.note: "cmd:not-declared" }'), { trustedRecipes: true });
    const checks = {
      executes: run.status === 'done' && String(command?.output).includes('weave-command-ran'),
      exitSuccess: exits[0]?.status === 'done' && exits[0]?.exit === 0 && exits[0]?.ok === true && JSON.stringify(exits[0]?.calls) === '["printf weave-command-ran"]',
      exitFailure: exits[1]?.status === 'failed' && exits[1]?.exit === 7 && exits[1]?.ok === false && JSON.stringify(exits[1]?.calls) === '["printf weave-command-ran"]',
      name: lowered.template?.nodes.some(node => node.recipe === 'cmd:echo') === true,
      roster: rosterNodes >= 639 && rosterPreserved === rosterNodes && rosterFailures.length === 0,
      declarations: declared >= 637 && declarationPreserved === declared,
      fullGraphs: fullNodes === rosterNodes && fullLowered >= 639 && fullPreserved === fullLowered && fullRefused === 0 && fullRefusals.length === 0,
      tabPolicy: tab.errors.length === 0 && tab.template?.nodes.some(node => node.recipe === 'cmd:tab-utilization-tick') === true
        && tabReader.min_idle_ms === 900000 && tabReader.nudge_cooldown_ms === 900000 && tabReader.max_context_percent === 80 && tabReader.max_buffer_bytes === 2097152,
      tabInvalidRefused: invalidTab.errors.some(issue => issue.path.endsWith('/policy')) && extraTab.errors.some(issue => issue.path.endsWith('/policy')),
      foreignTabRefused: foreignTab.errors.length > 0,
      landPolicy: land.errors.length === 0 && land.template?.policy?.batch.min === 2 && land.template?.policy?.batch.max === 4
        && land.template.nodes.some(node => node.recipe === 'cmd:land-enqueue'),
      landInvalidRefused: invalidLand.errors.some(issue => issue.path.includes('/policy/express/waitsForBatch')),
      foreignPolicyRefused: foreignLand.errors.length > 0,
      hiddenRefused: hidden.errors.some(issue => issue.path.includes('/ext')),
      undeclaredRefused: missingError === 'unknown command recipe for second: cmd:not-declared' && dispatched.length === 0,
    };
    ctx.recorder.event('declared command checks', { ...checks, rosterNodes, rosterPreserved, declared, declarationPreserved, fullNodes, fullPreserved, fullLowered, fullRefused, fullRefusals, rosterFailures });
    if (!Object.values(checks).every(Boolean)) return simWorldFailure('declared command checks failed', JSON.stringify(checks));
    return { ok: true };
  },
}];
