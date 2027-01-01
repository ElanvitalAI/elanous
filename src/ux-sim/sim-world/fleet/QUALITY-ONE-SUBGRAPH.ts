import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { codeBuildingWithoutQuality, qualityHandlers, type QualityPorts, type QualityResult } from '../../../kit/quality/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const parent = `graph_id: sim-quality
version: 1
entry_node: build
terminal_nodes: [done]
nodes:
  - { node_id: build, kind: agent, recipe: 'handler:sim-build', max_visits: 1 }
  - { node_id: quality, kind: subgraph, recipe: none, call: quality@1, max_visits: 1, budget: { inner_steps: 8 }, contract: { inputs: [head, base], tools: read-only, outputs: [result, evidence] }, input: { head: '$build.result.head', base: '$build.result.base' } }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: build, on: outcome, map: { ok: quality } }
  - { from: quality, on: outcome, map: { done: done, repair: done, unmeasured: done, failed: done } }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUALITY-ONE-SUBGRAPH', title: 'Quality checks run together and join to one verdict',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'quality');
    mkdirSync(join(root, 'graphs/units'), { recursive: true });
    writeFileSync(join(root, 'graphs/recipes.yaml'), '{}\n');
    writeFileSync(join(root, 'graphs/units/recipes.yaml'), '{}\n');
    writeFileSync(join(root, 'graphs/parent.yaml'), parent);
    writeFileSync(join(root, 'graphs/units/quality.yaml'), readFileSync(resolve('graphs/units/quality.yaml')));
    const flow = (extra: string) => `graph_id: flow\nversion: 1\nentry_node: implement\nterminal_nodes: [done]\nnodes:\n  - { node_id: implement, kind: agent, recipe: 'handler:si-implement', max_visits: 1 }\n${extra}  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n`;
    const check = join(ctx.universeRoot, 'check'); mkdirSync(check, { recursive: true });
    writeFileSync(join(check, 'omits.yaml'), flow(''));
    writeFileSync(join(check, 'includes.yaml'), flow('  - { node_id: quality, kind: subgraph, recipe: none, call: quality@1, max_visits: 1 }\n'));
    const omissions = codeBuildingWithoutQuality(check);
    ctx.recorder.event('quality.missing', { omissions });
    if (JSON.stringify(omissions) !== '["omits.yaml"]') return simWorldFailure('missing quality unit must be red', JSON.stringify(omissions));

    const run = async (unmeasured: boolean) => {
      let active = 0, peak = 0; const seen: string[] = [];
      const port = (name: string) => async () => {
        active++; peak = Math.max(peak, active); seen.push(name);
        await new Promise(r => setTimeout(r, 30)); active--;
        if (name === 'breaks' && unmeasured) throw new Error('no runner');
        return { status: 'good' as const, why: 'measured' };
      };
      const ports: QualityPorts = { findings: port('findings'), tested: port('tested'), breaks: port('breaks'), unsteady: port('unsteady') };
      const result = await runGraph(join(root, 'graphs/parent.yaml'), { quiet: true, madeByUs: true, deps: { root: join(root, unmeasured ? 'runs2' : 'runs1'), inProcessHandlers: {
        ...qualityHandlers(ports), 'sim-build': async () => ({ ok: true, outcome: 'ok', result: { head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', base: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }, evidence: {} }),
      } } });
      const call = result.unitCalls?.at(-1), end = result.nodes.find(n => n.nodeId === call?.node);
      if (!end?.ok) throw new Error(`unit failed: ${end?.error ?? result.status}`);
      const said = JSON.parse(String(end.output)) as { outcome: string; result: QualityResult };
      return { peak, seen: seen.sort(), said };
    };
    const all = await run(false);
    ctx.recorder.event('quality.parallel', all);
    if (all.peak < 2 || JSON.stringify(all.seen) !== '["breaks","findings","tested","unsteady"]' || all.said.outcome !== 'done' || all.said.result.verdict !== 'good' || JSON.stringify(all.said.result.unmeasured) !== '[]') return simWorldFailure('four steps run concurrently and join to good', JSON.stringify(all));
    const partial = await run(true);
    ctx.recorder.event('quality.unmeasured', partial);
    if (partial.said.outcome !== 'done' || partial.said.result.verdict !== 'good' || JSON.stringify(partial.said.result.unmeasured) !== '["breaks"]' || partial.said.result.steps.breaks.status !== 'unmeasured' || !partial.said.result.steps.breaks.why.includes('no runner') || partial.said.result.steps.findings.status !== 'good' || partial.said.result.steps.tested.status !== 'good' || partial.said.result.steps.unsteady.status !== 'good') return simWorldFailure('unmeasurable step is named without holding others', JSON.stringify(partial));
    return { ok: true };
  },
}];
