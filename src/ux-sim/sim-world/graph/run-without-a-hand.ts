// RUN-WITHOUT-A-HAND — 12-23: «how many runs ended without a person» could not be answered for any axis of the operating north star.
// Real: runGraph, its saved run files, the axis policy and reader. Given: small graphs, handlers, one written approval.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { decideGraphApproval, manageGraphRun, runGraph } from '../../../graph-runner/runner.js';
import type { GraphRunState } from '../../../graph-runner/runner-types.js';
import { axisLine, axisRows, handMark, loadAxes, runsOf } from '../../../graph-runner/hand-mark.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GRAPH = `graph_id: hand-scene
version: 1
entry_node: look
terminal_nodes: [done, failed]
nodes:
  - { node_id: look, kind: agent, recipe: 'handler:look', max_visits: 1 }
  - { node_id: act, kind: agent, recipe: 'handler:act', max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: look, on: outcome, map: { act: act, none: done, fail: failed } }
  - { from: act, on: outcome, map: { ok: done, fail: failed } }
`;
const AXES = loadAxes('axes: { scene: [{ graph: hand-scene, acted: { act: [ok] } }] }');
interface World { look?: string; act?: string; result?: Record<string, unknown>; hand?: string; startedBy?: string; window?: boolean; trigger?: boolean }
async function run(root: string, w: World): Promise<GraphRunState> {
  mkdirSync(root, { recursive: true }); const file = join(root, 'hand-scene.yaml'); writeFileSync(file, GRAPH); writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  const r = await runGraph(file, { input: w.window || w.trigger ? { window: '2026-12-23T00:00:00.000Z' } : {}, quiet: true, deps: { root, ...(w.startedBy ?? (w.trigger ? 'trigger' : undefined) ? { startedBy: w.startedBy ?? 'trigger' } : {}),
    inProcessHandlers: { look: async () => ({ ok: true, outcome: w.look ?? 'act' }), act: async () => ({ ok: true, outcome: w.act ?? 'ok', result: { node: 'act', ...w.result, ...(w.hand ? { hand: w.hand } : {}) } }) } } });
  return JSON.parse(readFileSync(join(root, 'graph-runs', 'hand-scene', `${r.runId}.json`), 'utf8')) as GraphRunState;
}
const line = (root: string) => axisLine(axisRows(runsOf(root, AXES, 0).runs, AXES, 0)[0]!);
const is = (got: unknown, want: unknown): string | null => JSON.stringify(got) === JSON.stringify(want) ? null : JSON.stringify(got);
const CASES: Record<string, (root: string) => Promise<string | null>> = {
  // a trigger starts it, it acts and ends: nobody touched it, and the file on disk says so
  'ALONE': async root => is([(await run(root, { trigger: true })).hand, line(root)], [{ by: 'nobody', acts: ['started by trigger'] }, 'scene · alone 1/1 · done 1 · failed 0 · open 0 · a person touched 0 · start not recorded 0']),
  // edge: a node says that a person did its part (the hand line landed the PR)
  'A-PERSON-LANDED': async root => is([(await run(root, { startedBy: 'goal-walks', hand: 'landed by the hand line' })).hand, line(root)], [{ by: 'person', acts: ['act: landed by the hand line'] }, 'scene · alone 0/1 · done 1 · failed 0 · open 0 · a person touched 1 · start not recorded 0']),
  // edge: a typed command starts it: not «alone», whatever it does
  'TYPED-WITH-A-WINDOW': async root => is([(await run(root, { startedBy: 'person', window: true })).hand, line(root)], [{ by: 'person', acts: ['started by a person'] }, 'scene · alone 0/1 · done 1 · failed 0 · open 0 · a person touched 1 · start not recorded 0']),
  'TYPED': async root => is((await run(root, { startedBy: 'person' })).hand, { by: 'person', acts: ['started by a person'] }),
  // edge: nobody wrote who started it (a window alone does not tell: a person can type one): its own number, never «alone»
  'START-UNKNOWN': async root => is([(await run(root, {})).hand?.by, (await run(root, { window: true })).hand?.by, line(root)], ['unknown', 'unknown', 'scene · alone 0/2 · done 2 · failed 0 · open 0 · a person touched 0 · start not recorded 2']),
  // edge: a run that only looked is no success, and a failed one is no «alone»
  'ONLY-LOOKED-AND-FAILED': async root => { await run(root, { trigger: true, look: 'none' }); await run(root, { trigger: true, act: 'fail' }); return is(line(root), 'scene · alone 0/1 · done 0 · failed 1 · open 0 · a person touched 0 · start not recorded 0'); },
  // edge: the graph ends «done» although a step was refused (spot retire, 12-23): a failure, with its reason
  'DONE-WITH-A-REFUSED-STEP': async root => { const f = join(root, 'graph-runs', 'hand-scene'), r = await run(root, { trigger: true }); r.nodes[1]!.output = '{"outcome":"fail","why":"host 12230852 still up"}';
    writeFileSync(join(f, `${r.runId}.json`), JSON.stringify(r)); const row = axisRows(runsOf(root, AXES, 0).runs, AXES, 0)[0]!; return is([row.alone, row.failed, row.causes], [0, 1, [{ why: 'hand-scene/act: host # still up', n: 1 }]]); },
  // edge: the step answered an outcome that is no change (`land: shadow`, `repair: expired`)
  'AN-ANSWER-THAT-CHANGED-NOTHING': async root => { const axes = loadAxes('axes: { scene: [{ graph: hand-scene, acted: { act: [landed] } }] }'); await run(root, { trigger: true }); return is(axisLine(axisRows(runsOf(root, axes, 0).runs, axes, 0)[0]!), 'scene · no run did anything'); },
  // edge: the step found nothing to do, its work was done before this walk, and a replay changed nothing: neither is a run that did something
  'NOTHING-DONE-AND-A-REPLAY': async root => { await run(root, { trigger: true, result: { done: [] } }); await run(root, { trigger: true, result: { before: true, why: 'commit abc123' } }); await run(root, { trigger: true, result: { why: 'shadow: would repair' } }); return is(line(root), 'scene · no run did anything'); },
  // edge: a graph that only measures is never a success of the axis; its failures stay in sight
  'ONLY-MEASURES': async root => { await run(root, { trigger: true }); await run(root, { trigger: true, look: 'fail' }); const axes = loadAxes('axes: { scene: [{ graph: hand-scene, looks: true }] }');
    return is(axisLine(axisRows(runsOf(root, axes, 0).runs, axes, 0)[0]!), 'scene · no graph does this yet · measured only 1 ok 1 failed'); },
  // edge: an approval and a waiver are a person's acts, also in a run that was saved before this field existed
  'OLD-RUN-WITH-AN-APPROVAL': async root => {
    const r = await run(root, { trigger: true }); delete r.hand; r.nodes[1]!.decidedBy = 'OP';
    writeFileSync(join(root, 'graph-runs', 'hand-scene', `${r.runId}.json`), JSON.stringify(r));
    return is([handMark(r), line(root)], [{ by: 'person', acts: ['act: decided by OP'] }, 'scene · alone 0/1 · done 1 · failed 0 · open 0 · a person touched 1 · start not recorded 0']);
  },
  // edge: a person approves without a name: the real pause, the real approval and the real resume of a run that a trigger started
  'APPROVED-WITHOUT-A-NAME': async root => {
    mkdirSync(root, { recursive: true }); const file = join(root, 'hand-scene.yaml');
    writeFileSync(join(root, 'recipes.yaml'), '{}\n'); writeFileSync(file, GRAPH.replace("kind: agent, recipe: 'handler:look', max_visits: 1", "kind: hitl, recipe: none, max_visits: 1, hitl: { options: [{ key: approve, exit: act }, { key: reject, exit: fail, default: true }] }, input: { approval: 'Go on?' }"));
    const deps = { root, startedBy: 'trigger', inProcessHandlers: { act: async () => ({ ok: true, outcome: 'ok', result: {} }) } };
    const paused = await runGraph(file, { input: {}, quiet: true, deps });
    decideGraphApproval(paused.graphId, paused.runId, 'approved', undefined, root);
    await runGraph(file, { resumeRunId: paused.runId, quiet: true, deps });
    const saved = JSON.parse(readFileSync(join(root, 'graph-runs', 'hand-scene', `${paused.runId}.json`), 'utf8')) as GraphRunState;
    return is([paused.status, saved.hand, line(root)], ['awaiting-approval', { by: 'person', acts: ['look: decided by a person without a name'] }, 'scene · alone 0/1 · done 1 · failed 0 · open 0 · a person touched 1 · start not recorded 0']); },
  // edge: each shipped «changed something» word is an exit of that node in its graph, so a renamed outcome cannot empty the count unseen
  'SHIPPED-WORDS-ARE-EXITS': async () => {
    const files = new Map([...new Bun.Glob('**/*.yaml').scanSync(join(policiesDir(), '..'))].flatMap(f => { const id = /^graph_id: *(\S+)/m.exec(readFileSync(join(policiesDir(), '..', f), 'utf8'))?.[1]; return id ? [[id, f] as const] : []; }));
    return is(loadAxes().flatMap(a => a.graphs).flatMap(g => { const edges = (parse(readFileSync(join(policiesDir(), '..', files.get(g.graph)!), 'utf8')) as { edges: { from: string; map?: object }[] }).edges;
      return Object.entries(g.acted).flatMap(([node, words]) => words.filter(w => !edges.some(e => e.from === node && Object.hasOwn(e.map ?? {}, w))).map(w => `${g.graph}/${node}: ${w}`)); }), []); },
  // edge: a person's run that failed is a failure and a person's; one that still runs is open and a person's
  'A-PERSON-AND-A-FAILURE': async root => { await run(root, { startedBy: 'person', act: 'fail' }); const r = await run(root, { startedBy: 'person' }); delete r.finishedAt; delete r.hand; r.status = 'running'; writeFileSync(join(root, 'graph-runs', 'hand-scene', `${r.runId}.json`), JSON.stringify(r));
    return is(line(root), 'scene · alone 0/2 · done 0 · failed 1 · open 1 · a person touched 2 · start not recorded 0'); },
  // edge: a person stops a run from outside, and the file says so; the system's own stop is not a person
  'STOPPED-FROM-OUTSIDE': async root => { const acts: unknown[] = []; for (const by of ['person', undefined]) { const r = await run(root, { trigger: true }); delete r.finishedAt; delete r.hand; r.status = 'running'; r.pid = 2 ** 30; writeFileSync(join(root, 'graph-runs', 'hand-scene', `${r.runId}.json`), JSON.stringify(r));
      acts.push(manageGraphRun('hand-scene', r.runId, 'stop', root, () => null, undefined, undefined, by).hand); }
    return is([acts, line(root)], [[{ by: 'person', acts: ['stop by a person'] }, { by: 'nobody', acts: ['started by trigger'] }], 'scene · alone 0/2 · done 0 · failed 2 · open 0 · a person touched 1 · start not recorded 0']); },
  // edge: the shipped fleet graphs: a run that never reached its commit did nothing, one that gave up is a failure
  'NEVER-REACHED-THE-WORK': async root => { const axes = loadAxes('axes: { scene: [{ graph: hand-scene, acted: { act: [ok] }, gaveUp: [failed] }] }'); await run(root, { trigger: true, look: 'none' }); await run(root, { trigger: true, look: 'fail' });
    const fleet = loadAxes().find(a => a.axis === 'fleet-share')!.graphs; return is([axisLine(axisRows(runsOf(root, axes, 0).runs, axes, 0)[0]!), fleet.map(g => Object.keys(g.acted).length > 0 && !!g.gaveUp?.length)], ['scene · alone 0/1 · done 0 · failed 1 · open 0 · a person touched 0 · start not recorded 0', [true, true]]); },
  // the shipped axes: five, and each names a graph
  'SHIPPED-AXES': async () => is(loadAxes().map(a => a.axis), ['local-first', 'repair-cycle', 'hq-relief', 'spot-demand', 'fleet-share']),
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = (name: string, root: string): Promise<string | null> => CASES[name]!(join(root, name));
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({
  id: `RUN-WITHOUT-A-HAND-${name}`, title: `A run says whether a person touched it: ${name}`,
  async run(ctx) { const red = await redOf(name, ctx.universeRoot); ctx.recorder.event('graph.hand', { ok: !red }); return red ? simWorldFailure(red) : { ok: true }; },
}));
