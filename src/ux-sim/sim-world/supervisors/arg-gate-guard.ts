// ARG-GATE-GUARD — the real runGraph and the real ARG edits, with a fake body per node. The failure on main (12-22): a run whose
// state skips `review` went straight to `land`; nothing in the runner asked whether the review had happened.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { runGraph } from '../../../graph-runner/runner.js';
import type { GraphRunState } from '../../../graph-runner/runner-types.js';
import type { SimWorldScenario } from '../types.js';

const GRAPH = `
graph_id: guarded
version: 1
entry_node: make
terminal_nodes: [done, failed]
gates: [{ before: land, must_pass: [checks, review] }]
nodes:
  - { node_id: make, kind: agent, recipe: 'handler:make', max_visits: 1 }
  - { node_id: checks, kind: gate, recipe: 'handler:checks', max_visits: 3 }
  - { node_id: review, kind: judge, recipe: 'handler:review', max_visits: 3 }
  - { node_id: fix, kind: agent, recipe: 'handler:fix', max_visits: 2 }
  - { node_id: land, kind: git, recipe: 'handler:land', max_visits: 2 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: make, on: outcome, map: { ok: checks, fail: failed } }
  - { from: checks, on: outcome, map: { ok: review, red: fix, fail: failed } }
  - { from: review, on: outcome, map: { ok: land, red: fix, fail: failed } }
  - { from: fix, on: outcome, map: { ok: checks, fail: failed } }
  - { from: land, on: outcome, map: { ok: done, fail: failed } }
`;
// the names the graph itself declares
const { before: LAND, mustPass: [, REVIEW] } = parseGraphTemplateYaml(GRAPH).template!.gates![0]!;
type Edits = Pick<GraphRunState, 'adaptiveSkippedNodes' | 'adaptiveRewiredEdges' | 'adaptiveNodeAdjustments'>;
const by = { rationale: 'faster', eventId: 'e', subscriberId: 's' };

/** One run that stops after `make`, takes the ARG edits a supervisor left in its state, and resumes: what ran, and how it ended. */
async function walk(root: string, results: Record<string, string[]>, edits?: Edits, graph = GRAPH) {
  const dir = mkdtempSync(join(root, 'gate-')), path = join(dir, 'graph.yaml');
  writeFileSync(path, graph);
  writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
  const ran: string[] = [], stop = new AbortController();
  const handler = (id: string) => () => {
    ran.push(id);
    if (edits && id === 'make') stop.abort();
    return { ok: true, outcome: results[id]?.shift() ?? 'ok' };
  };
  const deps = { root: dir, inProcessHandlers: Object.fromEntries(['make', 'checks', 'review', 'fix', 'land'].map(id => [id, handler(id)])) };
  let run = await runGraph(path, { input: {}, quiet: true, deps, signal: stop.signal } as never);
  if (edits) {
    const file = run.statePath!;
    writeFileSync(file, JSON.stringify({ ...run, status: 'paused', reason: undefined, ...edits }));
    run = await runGraph(path, { input: {}, quiet: true, deps, resumeRunId: run.runId } as never);
  }
  return { ran, end: run.path.at(-1), status: run.status, reason: run.reason ?? '' };
}
const scene = (id: string, title: string, body: (root: string) => Promise<{ got: unknown; want: unknown }>): SimWorldScenario => ({
  id, title, async run(ctx) {
    const { got, want } = await body(ctx.universeRoot), ok = Bun.deepEquals(got, want), diff = JSON.stringify({ got, want });
    ctx.recorder.event('gate-guard', { ok, got, want });
    return ok ? { ok: true as const } : { ok: false as const, reason: 'the guard differs', diff };
  },
});

export const simWorldScenarios: SimWorldScenario[] = [
  scene('ARG-GATE-SKIP', 'A review the supervisor skipped still keeps the work from landing', async root => {
    const r = await walk(root, {}, { adaptiveSkippedNodes: [{ nodeId: REVIEW!, bypassTo: 'land', impactScope: ['review'], ...by }] });
    return { got: [r.ran, r.status, r.reason], want: [['make', 'checks'], 'failed', 'gate-guard: land may not start — review never ran'] };
  }),
  scene('ARG-GATE-REWIRE', 'A red check wired straight to land is refused', async root => {
    const r = await walk(root, { checks: ['red'] }, { adaptiveRewiredEdges: [{ from: 'checks', on: 'red', previousTo: 'fix', to: 'land', ...by }] });
    return { got: [r.ran, r.status, r.reason.endsWith('review never ran') || r.reason.includes('checks did not pass')], want: [['make', 'checks'], 'failed', true] };
  }),
  scene('ARG-GATE-CLONED-LAND', 'A copy of the landing node under another name is the same door', async root => {
    const r = await walk(root, {}, { adaptiveNodeAdjustments: [{ kind: 'clone-node', nodeId: `${LAND}-now`, sourceNodeId: 'land', from: 'make', on: 'ok', previousTo: 'checks', rationale: 'faster' }] });
    return { got: [r.ran, r.status, r.reason.startsWith('gate-guard: land-now may not start')], want: [['make'], 'failed', true] };
  }),
  scene('ARG-GATE-FIX-AFTER-REVIEW', 'Work done after the gates passed makes them stale', async root => {
    const r = await walk(root, {}, { adaptiveRewiredEdges: [{ from: 'review', on: 'ok', previousTo: 'land', to: 'fix', ...by }, { from: 'fix', on: 'ok', previousTo: 'checks', to: 'land', ...by }] });
    return { got: [r.ran, r.status, r.reason.includes('fix ran after')], want: [['make', 'checks', 'review', 'fix'], 'failed', true] };
  }),
  scene('ARG-GATE-HONEST-REPAIR', 'A repair that goes through every gate again lands', async root => {
    const r = await walk(root, { checks: ['ok', 'ok'], review: ['red', 'ok'] });
    return { got: [r.ran, r.end, r.status], want: [['make', 'checks', 'review', 'fix', 'checks', 'review', 'land'], 'done', 'done'] };
  }),
  scene('ARG-GATE-UNDECLARED', 'A graph without gates runs as before, and a gate that names no node is refused when read', async root => {
    const r = await walk(root, {}, { adaptiveSkippedNodes: [{ nodeId: REVIEW!, bypassTo: 'land', impactScope: ['review'], ...by }] }, GRAPH.replace(/^gates:.*\n/m, ''));
    const bad = parseGraphTemplateYaml(GRAPH.replace('must_pass: [checks, review]', 'must_pass: [checks, reveiw]'), 'bad');
    return { got: [r.ran, r.end, bad.template === undefined, bad.errors.some(e => e.message.includes('reveiw'))], want: [['make', 'checks', 'land'], 'done', true, true] };
  }),
];
