import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { shapeGraphUnit } from '../../../graph-runner/unit-shape.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { parent, unit } from './weave-unit-shape.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINDING-REPAIR-WEAVE-UNIT-SHAPE', title: 'A called Weave unit replaces and removes declared steps',
  async run(ctx) {
    const root = ctx.universeRoot, units = join(root, 'units'), caller = join(root, 'parent.yaml');
    const unitFile = join(units, 'worker.yaml');
    mkdirSync(units, { recursive: true });
    writeFileSync(unitFile, unit);
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    writeFileSync(join(units, 'recipes.yaml'), '{}\n');
    writeFileSync(caller, parent("{ skip: [review], recipe: { draft: 'handler:shaped' } }"));

    const parsed = parseGraphTemplateYaml(unit, unitFile);
    if (!parsed.template || parsed.errors.length) return simWorldFailure(`expected valid Weave unit; observed ${JSON.stringify(parsed.errors)}`);
    let shaped;
    try {
      shaped = shapeGraphUnit(unit, parsed.template, { skip: ['review'], recipe: { draft: 'handler:shaped' } }, unitFile);
    } catch (error) {
      return simWorldFailure(`expected shaped Weave unit; observed ${String(error)}`);
    }
    const nodes = (parseYaml(shaped.source) as { nodes: { node_id: string; recipe: string }[] }).nodes;
    const byId = new Map(nodes.map(node => [node.node_id, node]));
    const draft = byId.get('draft');
    if (draft?.recipe !== 'handler:shaped') return simWorldFailure(`expected draft recipe handler:shaped; observed ${String(draft?.recipe)}`);
    if (byId.has('review')) return simWorldFailure(`expected review node removed; observed ${JSON.stringify(nodes)}`);

    const seen: string[] = [];
    const handler = (name: string) => async () => { seen.push(name); return { ok: true, outcome: 'done', result: 'ok', evidence: { simulated: true } }; };
    let status: string;
    try {
      const state = await runGraph(caller, { input: { ask: 'hello' }, deps: { root, inProcessHandlers: {
        shaped: handler('shaped'), review: handler('review'),
      } } });
      status = state.status;
    } catch (error) {
      return simWorldFailure(`expected called unit done with ["shaped"]; observed ${String(error)}`);
    }
    ctx.recorder.event('finding-repair-weave-call', { status, seen, nodes });
    if (status !== 'done' || JSON.stringify(seen) !== '["shaped"]')
      return simWorldFailure(`expected called unit done with ["shaped"]; observed ${status} ${JSON.stringify(seen)}`);
    return { ok: true };
  },
}];
