import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import { codeBuildingWithoutQuality, judgeQuality, qualityHandlers, unboundQuality, QUALITY_STEPS, type QualityPorts, type QualityResult, type StepRead } from './index.js';

const ROOT = resolve(import.meta.dir, '../../..'), HEAD = 'a'.repeat(40), BASE = 'b'.repeat(40);
const good: StepRead = { status: 'good', why: 'fine' };
const PARENT = `graph_id: sim-quality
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

/** Runs the shipped unit as a parent graph includes it. */
async function include(handlers: Record<string, unknown>, built = { head: HEAD, base: BASE }): Promise<{ exit: string; result: QualityResult }> {
  const dir = mkdtempSync(join(tmpdir(), 'quality-unit-'));
  try {
    mkdirSync(join(dir, 'graphs/units'), { recursive: true });
    for (const f of ['graphs/recipes.yaml', 'graphs/units/recipes.yaml']) writeFileSync(join(dir, f), '{}\n');
    writeFileSync(join(dir, 'graphs/sim-quality.yaml'), PARENT);
    writeFileSync(join(dir, 'graphs/units/quality.yaml'), readFileSync(join(ROOT, 'graphs/units/quality.yaml')));
    const run = await runGraph(join(dir, 'graphs/sim-quality.yaml'), { quiet: true, madeByUs: true, deps: { root: join(dir, 'runs'), inProcessHandlers: {
      ...handlers, 'sim-build': async () => ({ ok: true, outcome: 'ok', result: built, evidence: {} }) } as never } });
    const call = run.unitCalls?.at(-1), end = run.nodes.find(n => n.nodeId === call?.node);
    expect(end?.ok, `the unit did not end: ${end?.error ?? run.status}`).toBe(true);
    const said = JSON.parse(String(end!.output)) as { outcome: string; result: QualityResult };
    return { exit: said.outcome, result: said.result };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const ports = (more: Partial<QualityPorts> = {}): QualityPorts => ({ findings: () => good, tested: () => good, breaks: () => good, unsteady: () => good, ...more });

test('judge: bad wins, one unmeasured step is named and holds nothing, all unmeasured says so', () => {
  const steps = (o: Partial<Record<(typeof QUALITY_STEPS)[number], StepRead>>) => ({ findings: good, tested: good, breaks: good, unsteady: good, ...o });
  expect(judgeQuality(steps({})).verdict).toBe('good');
  const one = judgeQuality(steps({ breaks: { status: 'unmeasured', why: 'no runner' } }));
  expect([one.verdict, one.unmeasured]).toEqual(['good', ['breaks']]);
  expect(judgeQuality(steps({ breaks: { status: 'unmeasured', why: 'x' }, findings: { status: 'bad', why: '3 new', n: 3 } })).verdict).toBe('repair');
  const none = Object.fromEntries(QUALITY_STEPS.map(s => [s, { status: 'unmeasured', why: 'x' }])) as never;
  expect(judgeQuality(none).verdict).toBe('unmeasured');
});

test('the shipped unit runs the four steps side by side and joins them to one verdict', async () => {
  const open: string[] = []; let peak = 0; const seen: string[] = [];
  const slow = (name: string) => async (): Promise<StepRead> => { open.push(name); peak = Math.max(peak, open.length); seen.push(name); await new Promise(r => setTimeout(r, 40)); open.splice(open.indexOf(name), 1); return good; };
  const r = await include(qualityHandlers(ports({ findings: slow('findings'), tested: slow('tested'), breaks: slow('breaks'), unsteady: slow('unsteady') })));
  expect(r.exit).toBe('done'); expect(r.result.verdict).toBe('good'); expect(seen.sort()).toEqual([...QUALITY_STEPS].sort());
  expect(peak).toBeGreaterThan(1);   // not one after the other
});

test('one step that finds something sends the work to repair', async () => {
  const r = await include(qualityHandlers(ports({ tested: () => ({ status: 'bad', why: '4 changed lines have no test', n: 4 }) })));
  expect(r.exit).toBe('repair'); expect(r.result.steps.tested.n).toBe(4); expect(r.result.why).toContain('tested');
});

test('one step that cannot be measured says so and holds nothing else (throwing, nonsense, or missing)', async () => {
  for (const bad of [() => { throw new Error('no coverage tool'); }, () => ({ nonsense: 1 }) as never]) {
    const r = await include(qualityHandlers(ports({ breaks: bad })));
    expect(r.exit).toBe('done'); expect(r.result.unmeasured).toEqual(['breaks']); expect(r.result.steps.breaks.status).toBe('unmeasured');
    expect(r.result.steps.findings.status).toBe('good'); expect(r.result.steps.unsteady.status).toBe('good');
  }
  const r = await include(qualityHandlers(ports({ breaks: () => { throw new Error('x'); }, findings: () => ({ status: 'bad', why: '1 new', n: 1 }) })));
  expect([r.exit, r.result.unmeasured]).toEqual(['repair', ['breaks']]);   // the broken one does not hide the other's finding
});

test('a graph that includes the unit and says nothing about measuring: unmeasured, and says so; so does a bad ask', async () => {
  const r = await include(unboundQuality); expect(r.exit).toBe('unmeasured'); expect(r.result.steps.findings.why).toContain('has not said how');
  const none = await include(qualityHandlers(ports()), { head: 'not-a-commit', base: BASE }); expect(none.exit).toBe('unmeasured');
});

test('check: a code-building graph that leaves quality@1 out is red, one that includes it is not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quality-check-'));
  try {
    mkdirSync(join(dir, 'flows'));
    // source: #53835 — the text of a small test graph, one visit per node
    const flow = (id: string, extra = '') => `graph_id: ${id}\nversion: 1\nentry_node: implement\nterminal_nodes: [done]\nnodes:\n  - { node_id: implement, kind: agent, recipe: 'handler:si-implement', max_visits: 1 }\n${extra}  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n`;
    writeFileSync(join(dir, 'flows/omits.yaml'), flow('omits'));
    writeFileSync(join(dir, 'flows/includes.yaml'), flow('includes', '  - { node_id: quality, kind: subgraph, recipe: none, call: quality@1, max_visits: 1 }\n'));
    writeFileSync(join(dir, 'flows/reads.yaml'), flow('reads').replace("'handler:si-implement'", "'handler:plan'"));
    expect(codeBuildingWithoutQuality(dir)).toEqual(['flows/omits.yaml']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Existing graphs that build code and do not include the unit yet. New ones may not join this list; each one leaves it when it includes quality@1.
const NOT_YET = ['goal-flow/goal-to-main.yaml', 'implement-loop.yaml'];
test('check on the repo: no new code-building graph without quality@1, and the list only shrinks', () => {
  expect(codeBuildingWithoutQuality(join(ROOT, 'graphs'))).toEqual(NOT_YET);
});

test('the page reads the result types from a file that imports nothing', () => {
  const root = new URL('../../../', import.meta.url);
  expect(readFileSync(new URL('src/kit/quality/result.ts', root), 'utf8')).not.toMatch(/^import\b|\bfrom ['"]|\bimport\(/mu);
  expect(readFileSync(new URL('apps/pwa/src/nexus/client.ts', root), 'utf8')).not.toMatch(/kit\/quality\/(?!result')/u); // the rest brings the whole server into the page's type check
});
