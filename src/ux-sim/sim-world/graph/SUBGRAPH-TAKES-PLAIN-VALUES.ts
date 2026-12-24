// SUBGRAPH-TAKES-PLAIN-VALUES — one unit, started with other values: numbers, sentences, lists and maps arrive as they were written, references are filled in.
// On 12-24 HQ's record had 475 of 537 runs of federation-health-sweep whose autopsy never ran: «unit input missing: autopsy-unit.ask» for a written sentence.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import type { InProcessHandlerContext } from '../../../graph-runner/in-process-registry.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { handoverHandlers } from '../../../kit/handover/index.js';
import type { SimWorldScenario } from '../types.js';

type Values = Record<string, unknown>;
const gates = (names: readonly string[]) => names.map(node_id => ({ node_id, kind: 'gate', recipe: 'none', max_visits: 1 }));
const call = (node_id: string, unit: string, inputs: readonly string[], input: Values, more: Values = {}) =>
  ({ node_id, kind: 'subgraph', recipe: 'none', call: unit, max_visits: 1, budget: { inner_steps: 8 }, contract: { inputs, tools: 'none', outputs: ['result', 'evidence'] }, input, ...more });
const step = (node_id: string, recipe: string) => ({ node_id, kind: 'agent', recipe: `handler:${recipe}`, max_visits: 1, contract: { inputs: [], tools: 'none', outputs: ['result', 'evidence'] } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBGRAPH-TAKES-PLAIN-VALUES',
  title: 'One unit is called with other values: what was written arrives as it stands, and a reference is filled in',
  async run(ctx) {
    const root = join(import.meta.dir, '../../../..'), dir = join(ctx.universeRoot, 'graphs'), units = join(dir, 'units'), IN = ['count', 'text', 'list'];
    mkdirSync(units, { recursive: true }); for (const d of [dir, units]) writeFileSync(join(d, 'recipes.yaml'), '{}\n');
    /** Nodes in a row, then `done`. */
    const write = (at: string, id: string, nodes: Array<Values & { node_id: string }>, unit?: Values, exits: readonly string[] = ['done']) => {
      const path = join(at, `${id}.yaml`);
      writeFileSync(path, stringify({ graph_id: id, version: 1, ...(unit ? { unit } : {}), entry_node: nodes[0]!.node_id, terminal_nodes: ['done', 'failed'], nodes: [...nodes, ...gates(['done', 'failed'])],
        edges: nodes.map((n, i) => ({ from: n.node_id, on: 'outcome', map: n.kind === 'subgraph' ? { ...Object.fromEntries(exits.map(x => [x, nodes[i + 1]?.node_id ?? 'done'])), ...(exits.length === 1 ? { failed: 'failed' } : {}) } : { ok: nodes[i + 1]?.node_id ?? 'done', fail: 'failed' } })) }));
      return path;
    };
    const unit = { inputs: IN, outputs: ['result', 'evidence'], exits: ['done', 'failed'] };
    write(units, 'worker', [step('see', 'sim-see')], unit);
    write(units, 'outer', [call('inner', 'worker@1', IN, { count: '$input.count', text: 'said by the middle one', list: ['$input.text', { of: '$input.list' }] })], unit);
    let seen: Values[] = [], open = 0, most = 0;
    const handlers = {
      'sim-start': async () => ({ ok: true, outcome: 'ok', result: { sha: 'abc', items: ['a', 'b'] }, evidence: {} }),
      'sim-see': async (c: InProcessHandlerContext) => { most = Math.max(most, ++open); await new Promise(r => setTimeout(r, 60)); open--; seen.push(Object.fromEntries(IN.map(k => [k, (c.input as Values)[k]]))); return { ok: true, outcome: 'ok', result: { seen: true }, evidence: {} }; },
    };
    let n = 0;
    const run = async (path: string, input: Values = {}) => { seen = []; most = 0; return runGraph(path, { input, quiet: true, deps: { root: join(ctx.universeRoot, `runs-${n++}`), inProcessHandlers: handlers } }); };
    const why = (r: Awaited<ReturnType<typeof run>>) => JSON.stringify(r.nodes.filter(x => !x.ok).map(x => [x.nodeId, x.error]));

    // C1 one unit, three calls, other values. A sentence that ends with `?` is a sentence.
    const three = write(dir, 'three', [step('start', 'sim-start'),
      call('first', 'worker@1', IN, { count: 7, text: 'Is it done?', list: [] }),
      call('second', 'worker@1', IN, { count: 0, text: 'It costs $5 a day', list: ['x', 2, true, null] }),
      call('third', 'worker@1', IN, { count: false, text: '$input.name', list: { sha: '$start.result.sha', deep: [{ of: '$input.name' }], plain: 'as it is' } })]);
    let r = await run(three, { name: 'n1' }); assert.equal(r.status, 'done', why(r));
    assert.deepEqual(seen, [{ count: 7, text: 'Is it done?', list: [] }, { count: 0, text: 'It costs $5 a day', list: ['x', 2, true, null] }, { count: false, text: 'n1', list: { sha: 'abc', deep: [{ of: 'n1' }], plain: 'as it is' } }]);
    // C2 two at once: each has its own values
    const two = write(dir, 'two', [step('start', 'sim-start'), call('both', 'worker@1', IN, { __graphV2MapChildRuns: { over: '$start.result.items', as: 'item', maxParallel: 2 }, count: 3, text: 'Same for both?', list: ['$start.result.sha', '$input.name'] })]);
    const [a, b] = await Promise.all([run(two, { name: 'n2' }), run(two, { name: 'n3' })]);
    assert.deepEqual([a.status, b.status], ['done', 'done'], why(a) + why(b)); assert.ok(most >= 2);
    assert.deepEqual(seen.map(x => JSON.stringify(x)).sort(), ['n2', 'n2', 'n3', 'n3'].map(x => JSON.stringify({ count: 3, text: 'Same for both?', list: ['abc', x] })));
    // C3 a child of a child: the middle one passes on what it got, and adds its own
    r = await run(write(dir, 'deep', [call('go', 'outer@1', IN, { count: 9, text: 'from above', list: [1] })])); assert.equal(r.status, 'done', why(r));
    assert.deepEqual(seen, [{ count: 9, text: 'said by the middle one', list: ['from above', { of: [1] }] }]);
    // E1 a reference that leads to nothing is still missing, also inside a list, and with `?` it may be absent only where the run brings the value
    for (const text of ['$input.nobody', ['$nobody.result.x'], '$input.nobody?']) { r = await run(write(dir, 'lost', [call('go', 'worker@1', IN, { count: 1, text, list: [] })])); assert.equal(r.status, 'failed'); assert.match(why(r), /unit input missing: go\.text/); assert.equal(seen.length, 0); }
    r = await run(write(dir, 'brought', [call('go', 'worker@1', IN, { count: 1, text: '$input.nobody?', list: [] })]), { text: 'brought by the run' }); assert.deepEqual(seen, [{ count: 1, text: 'brought by the run', list: [] }]);
    // U1 the autopsy of the four shipped graphs, each with its node as it is written there
    cpSync(join(root, 'graphs/units/autopsy.yaml'), join(units, 'autopsy.yaml'));
    for (const g of ['brd-pr-triage', 'federation-health-sweep', 'job-overrun-reaper', 'pipeline-council']) {
      const doc = parse(readFileSync(join(root, `graphs/triggers/${g}.yaml`), 'utf8')) as { nodes: Array<Values & { node_id: string }>; edges: Array<{ from: string; map: Values }> };
      const node = doc.nodes.find(x => x.call === 'autopsy@1')!, exits = Object.keys(doc.edges.find(e => e.from === node.node_id)!.map), path = join(dir, `real-${g}.yaml`);
      writeFileSync(path, stringify({ graph_id: `real-${g}`, version: 1, entry_node: node.node_id, terminal_nodes: ['done', 'failed'], nodes: [node, ...gates(['done', 'failed'])], edges: [{ from: node.node_id, on: 'outcome', map: Object.fromEntries(exits.map(x => [x, 'done'])) }] }));
      const real = await runGraph(path, { input: {}, quiet: true, deps: { root: join(ctx.universeRoot, `real-${g}`) } });
      assert.equal(real.unitCalls?.length, 1, `${g}: ${why(real)}`); assert.equal(real.status, 'done', `${g}: ${why(real)}`);
    }
    // U2 the shipped handover@1, twice with other values: one piece moved too often, the other one begins again
    cpSync(join(root, 'graphs/units/handover.yaml'), join(units, 'handover.yaml'));
    const HI = ['work', 'saved', 'leaving', 'turn'], owned: string[] = [], rows: string[] = [], at = Date.now();
    const hand = (node_id: string, input: Values) => call(node_id, 'handover@1', HI, input, { budget: { inner_steps: 12 } });
    const twice = write(dir, 'twice', [hand('one', { work: 'piece-1', saved: null, leaving: { why: 'its server goes away', since: at, moves: 3 }, turn: 4 }), hand('two', { work: 'piece-2', saved: null, leaving: { why: 'its server goes away', since: at }, turn: 1 })], undefined, ['moved', 'waits', 'fresh', 'person']);
    const both = await runGraph(twice, { input: {}, quiet: true, deps: { root: join(ctx.universeRoot, 'twice'), inProcessHandlers: handoverHandlers({ now: () => at, receive: () => true, ended: () => true, place: () => 'p', own: x => { owned.push(`${x.work}@${x.turn}`); return x.turn + 1; }, start: () => true, record: x => { rows.push(`${x.work} ${x.exit}`); } }) } });
    assert.equal(both.status, 'done', why(both)); assert.deepEqual([both.unitCalls?.map(x => x.exit), owned, rows], [['person', 'fresh'], ['piece-2@1'], ['piece-1 person', 'piece-2 fresh']]);
    ctx.recorder.event('values arrived', { calls: n });
    return { ok: true };
  },
}];
