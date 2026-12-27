import { afterAll, setSystemTime, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runOverlay } from '../../../apps/pwa/src/components/workflows/run-overlay';
import { decideGraphApproval } from '../../graph-runner/runner.js';
import { effectiveInstanceRoot, prodInstanceRoot } from '../../instance/resolve.js';
import { loadChaosCatalog } from '../../kit/chaos-drill/catalog.js';
import { drillLedgerPath, readDrillLedger } from '../../kit/chaos-drill/executor.js';
import { parseAssumptions } from '../../ux-sim/simkit/assumptions.js';
import { runEdgeScenarios } from './edges.js';
import { comparePlayWeaves, injectPlayChaos, injectPlayToTest, playWeave, readPlay } from './play.js';

const FIX = join(import.meta.dir, 'fixtures');
const yaml = readFileSync(join(FIX, 'weave-play-demo.yaml'), 'utf8');
const stored = parseAssumptions(readFileSync(join(FIX, 'weave-play-demo.play.yaml'), 'utf8'));
const roots: string[] = [];
const fresh = () => { const r = mkdtempSync(join(tmpdir(), 'weave-play-')); roots.push(r); return r; };
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const hash = (t: string) => createHash('sha256').update(t).digest('hex');

async function approve(root: string, initial: Awaited<ReturnType<typeof playWeave>>, stopBefore?: string) {
  if (!initial.ok) throw new Error(initial.error);
  expect(initial.play.status).toBe('needs-human');
  expect(initial.detail.lastNode).toBe('approve-post');
  expect(initial.play.outputs).toEqual([]);
  const dir = join(root, 'weave-play', initial.play.playId);
  const record = JSON.parse(readFileSync(join(dir, 'play.json'), 'utf8')) as { runGraphId: string };
  const decision = decideGraphApproval(record.runGraphId, initial.play.runId, 'approved', 'person', join(dir, 'state'),
    { nodeId: 'approve-post', visit: 1 });
  expect(decision.pending?.decision).toBe('approved');
  const continued = await playWeave({ yaml, root, continuePlayId: initial.play.playId, ...(stopBefore ? { stopBefore } : {}) });
  if (!continued.ok) throw new Error(continued.error);
  expect(continued.play.playId).toBe(initial.play.playId);
  return continued;
}

describe('playWeave', () => {
  test('whole Play: done · one message output · cost 0 · steps feed runOverlay', async () => {
    const root = fresh();
    const initial = await playWeave({ yaml, root, stored });
    const out = await approve(root, initial);
    expect(out.play.status).toBe('done');
    expect(out.play.outputs.map(o => o.kind)).toEqual(['message']);
    expect(out.play.outputs[0]!.body).toContain('summary:');
    expect(out.play.costUsd).toBe(0);
    expect(out.play.llmCalls.live).toBe(0);
    expect(out.play.llmCalls.stubbed).toBe(1);
    const overlay = runOverlay({ runId: out.play.runId, graphVersion: null, steps: out.play.steps });
    expect(overlay.finished).toBe(true);
    expect(overlay.nodes.done?.state).toBe('done');
    expect(overlay.nodes.notify?.state).toBe('done');
    expect(Object.keys(overlay.nodes)).toEqual(['fetch', 'summarize', 'worth-posting', 'approve-post', 'notify', 'done']);
    expect(out.play.steps.filter(s => s.type === 'node-enter').map(s => (s as { node: string }).node)).toEqual(['fetch', 'summarize', 'worth-posting', 'approve-post', 'notify', 'done']);
    expect(readPlay(root, out.play.playId)?.status).toBe('done');
    expect(existsSync(join(root, 'weave-play', out.play.playId, 'receipt.json'))).toBe(true);
  });

  test('a returned designRef replaces the outside send exactly once and persists only bounded wire fields', async () => {
    const root = fresh();
    const design = { boardId: 'draft', frameId: 'variant', projectId: 'shop', mediaRef: 'preview.png' };
    const result = { designRef: { ...design, privateField: 'omit', reason: 'x'.repeat(100000) } };
    const base = stored.sets[0]!;
    const initial = await playWeave({ yaml, root, stored: { ...stored, sets: [
      { ...base, stubs: { ...base.stubs, notify: { result } } },
    ] } });
    const out = await approve(root, initial);
    const outputs = readPlay(root, out.play.playId)?.outputs;
    expect(outputs).toHaveLength(1);
    expect(outputs?.[0]).toMatchObject({ node: 'notify', kind: 'design', body: '' });
    expect(outputs?.[0]?.design).toEqual(design);
  });

  test('default clock twice → same outputs hash (reproducible)', async () => {
    const a = await playWeave({ yaml, root: fresh(), stored });
    const b = await playWeave({ yaml, root: fresh(), stored });
    if (!a.ok || !b.ok) throw new Error('play failed');
    expect(JSON.stringify(a.play.outputs)).toBe(JSON.stringify(b.play.outputs));
    expect(a.play.steps.map(s => s.ts)).toEqual(b.play.steps.map(s => s.ts));
  });

  test('partial Play from a middle node: upstream not executed', async () => {
    const root = fresh();
    const initial = await playWeave({ yaml, root, stored, from: 'worth-posting' });
    const out = await approve(root, initial);
    expect(out.play.status).toBe('done');
    expect(out.detail.calls.filter(c => c.nodeId === 'fetch' || c.nodeId === 'make')).toEqual([]);
    expect(out.play.steps.filter(s => s.type === 'node-enter').map(s => (s as { node: string }).node)).toEqual(['worth-posting', 'approve-post', 'notify', 'done']);
  });

  test('partial Play from a recorded Play reuses its upstream outputs', async () => {
    const root = fresh();
    const first = await approve(root, await playWeave({ yaml, root, stored }));
    const out = await playWeave({ yaml, root, stored, from: 'notify', recordedPlayId: first.play.playId });
    if (!out.ok) throw new Error(out.error);
    expect(out.play.status).toBe('done');
    expect(out.play.outputs[0]!.body).toBe(first.play.outputs[0]!.body);
    expect(out.detail.calls.filter(c => c.nodeId === 'fetch')).toEqual([]);
  });

  test('a recording from another graph version cannot seed a partial Play', async () => {
    const root = fresh();
    const first = await playWeave({ yaml, root, stored });
    if (!first.ok) throw new Error(first.error);
    const changed = yaml.replace('channel: team', 'channel: other');
    const out = await playWeave({ yaml: changed, root, stored, from: 'notify', recordedPlayId: first.play.playId });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/recording-graph-changed/);
  });

  test('breakpoint → paused · live edit → continue · intervention row · canonical untouched', async () => {
    const root = fresh();
    const before = hash(yaml);
    const initial = await playWeave({ yaml, root, stored, stopBefore: 'notify' });
    const paused = await approve(root, initial, 'notify');
    expect(paused.play.status).toBe('paused');
    expect(paused.play.pausedAt).toBe('notify');
    expect(paused.play.outputs).toEqual([]);
    expect(paused.play.pausedWith).toEqual({ channel: 'team', text: '$summarize.result.ref' });
    const cont = await playWeave({ yaml, root, stored, continuePlayId: paused.play.playId, override: { node: 'notify', with: { text: 'edited by hand' }, why: 'try a shorter note' }, by: 'tester' });
    if (!cont.ok) throw new Error(cont.error);
    expect(cont.play.status).toBe('done');
    expect(cont.play.playId).toBe(paused.play.playId);
    expect(cont.play.interventions).toHaveLength(1);
    expect(cont.play.interventions[0]!.after.text).toBe('edited by hand');
    expect(cont.play.interventions[0]!.before.text).toBe('$summarize.result.ref');
    expect(cont.play.outputs[0]!.body).toBe('edited by hand');
    expect(hash(yaml)).toBe(before);
    const ledger = readFileSync(join(root, 'weave-play', paused.play.playId, 'play.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(ledger.filter(r => r.kind === 'intervention')).toHaveLength(1);
    expect(cont.detail.calls.filter(c => c.nodeId === 'fetch')).toEqual([]);
  });

  test('unchanged breakpoint input does not record an intervention', async () => {
    const root = fresh();
    const paused = await playWeave({ yaml, root, stored, stopBefore: 'worth-posting' });
    if (!paused.ok) throw new Error(paused.error);
    expect(paused.play.status).toBe('paused');
    const resumed = await playWeave({ yaml, root, stored, continuePlayId: paused.play.playId,
      override: { node: 'worth-posting', with: { prior: '$summarize.result' } } });
    if (!resumed.ok) throw new Error(resumed.error);
    expect(resumed.play.status).toBe('needs-human');
    expect(resumed.play.interventions).toEqual([]);
    const dir = join(root, 'weave-play', paused.play.playId);
    const ledger = readFileSync(join(dir, 'play.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(ledger.filter(row => row.kind === 'intervention')).toEqual([]);
    expect(existsSync(join(dir, 'graph.edit-1.yaml'))).toBe(false);
  });

  test('an IR (harness graph.yaml) graph plays as is through the same fake boundary · breakpoint carries its input', async () => {
    const ir = `graph_id: weave-play-ir-demo\nversion: 1\nentry_node: collect\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: collect, kind: capability, recipe: none, requires: extract.item@1, max_visits: 1 }\n  - { node_id: post, kind: capability, recipe: none, requires: notify.channel@1, max_visits: 1, input: { channel: team, text: hello } }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: collect, on: outcome, map: { ok: post, fail: failed } }\n  - { from: post, on: outcome, map: { ok: done, fail: failed } }\n`;
    const root = fresh();
    const out = await playWeave({ yaml: ir, root });
    if (!out.ok) throw new Error(out.error);
    expect(out.play.status).toBe('done');
    expect(out.play.graphId).toBe('weave-play-ir-demo');
    expect(out.detail.calls.filter(c => c.kind === 'capability').map(c => c.nodeId)).toEqual(['collect', 'post']);
    const paused = await playWeave({ yaml: ir, root, stopBefore: 'post' });
    if (!paused.ok) throw new Error(paused.error);
    expect(paused.play.pausedWith).toEqual({ channel: 'team', text: 'hello' });
  });

  test('a recording of another graph (same node ids) cannot seed a partial Play', async () => {
    const root = fresh();
    const other = yaml.replace('id: weave-play-demo', 'id: weave-play-other');
    const first = await playWeave({ yaml: other, root, stored });
    if (!first.ok) throw new Error(first.error);
    const out = await playWeave({ yaml, root, stored, from: 'notify', recordedPlayId: first.play.playId });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/recorded play is for another graph\/version/);
    expect(existsSync(join(root, 'weave-play'))).toBe(true);
  });

  test('cmd recipe nodes in a real Play: stub · failFirst · fake-clock timeout · edge table — no process', async () => {
    const ir = `graph_id: weave-play-cmd-demo\nversion: 1\nentry_node: build\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: build, kind: gate, recipe: cmd:build, max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: build, on: outcome, map: { ok: done, fail: failed } }\n`;
    const recipes = 'build: { command: "make all" }\n';
    const doc = { apiVersion: 'elanous.dev/simkit-assumptions/v1' as const, graph: 'weave-play-cmd-demo', sets: [
      { name: 'ok', stubs: { build: { result: { artifact: 'out.txt' } } } },
      { name: 'flaky', failFirst: { build: 1 } },
      { name: 'slow', stubs: { build: { delayMs: 10_000_000 } } },
    ] };
    const run = async (set: string) => {
      const out = await playWeave({ yaml: ir, recipes, root: fresh(), stored: doc, set });
      if (!out.ok) throw new Error(out.error);
      return out;
    };
    const ok = await run('ok');
    expect(ok.detail.lastNode).toBe('done');
    expect(ok.detail.calls.map(c => [c.kind, c.nodeId, c.answer])).toEqual([['bash', 'build', 'stub']]);
    expect((await run('flaky')).detail.lastNode).toBe('failed');
    const slow = await run('slow');
    expect(slow.detail.lastNode).toBe('failed');
    expect(slow.detail.calls.map(c => c.answer)).toEqual(['timeout']);
    const table = await runEdgeScenarios({ yaml: ir, recipes, root: fresh(), set: doc.sets[0]!, count: 5, seed: 2 });
    // Every axis is in the table and each row carries its assumption into the cmd node: the three failure axes end failed
    // (stub fail · failFirst past max_visits · fake-clock timeout); an empty trigger or a skewed clock still ends done.
    const byAxis = Object.fromEntries(table.rows.map(r => [r.axis, r.status]));
    expect(byAxis).toEqual({ 'node-fail': 'failed', 'node-timeout': 'failed', 'flaky-boundary': 'failed', 'empty-trigger': 'done', 'clock-skew': 'done' });
    expect(table.passed).toBe(5);
  });

  test('IR cmd recipes missing from the sidecar answer as stubs (terminal output) — no process, Play done', async () => {
    const ir = `graph_id: weave-play-cmd-three\nversion: 1\nentry_node: fetch\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: fetch, kind: gate, recipe: cmd:fetch-page, max_visits: 1 }\n  - { node_id: build, kind: gate, recipe: cmd:build-site, max_visits: 1 }\n  - { node_id: report, kind: gate, recipe: cmd:print-report, max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: fetch, on: outcome, map: { ok: build, fail: failed } }\n  - { from: build, on: outcome, map: { ok: report, fail: failed } }\n  - { from: report, on: outcome, map: { ok: done, fail: failed } }\n`;
    const set = { name: 's', stubs: { report: { result: { stdout: 'pages: 3 · built ok' } } } };
    const out = await playWeave({ yaml: ir, root: fresh(), setOverride: set });
    if (!out.ok) throw new Error(out.error);
    expect(out.play.status).toBe('done');
    expect(out.detail.calls.map(c => [c.kind, c.nodeId, c.answer])).toEqual([['bash', 'fetch', 'echo'], ['bash', 'build', 'echo'], ['bash', 'report', 'stub']]);
    expect(out.play.outputs.map(o => o.kind)).toEqual(['json', 'json', 'json', 'terminal', 'terminal', 'terminal']);
    expect(out.play.outputs[5]!.body).toBe('pages: 3 · built ok');
    // Warnings point at the node that names the recipe (node id ≠ recipe name here).
    expect(out.play.outputs.filter(o => o.kind === 'json').map(o => [o.node, o.contract])).toEqual([['fetch', 'cmd:fetch-page'], ['build', 'cmd:build-site'], ['report', 'cmd:print-report']]);
  });

  test('a broken IR recipes sidecar is a structured refusal with no Play written', async () => {
    const ir = `graph_id: weave-play-bad-recipes\nversion: 1\nentry_node: build\nterminal_nodes: [done]\nnodes:\n  - { node_id: build, kind: gate, recipe: cmd:build, max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: build, to: done }\n`;
    const root = fresh();
    for (const recipes of ['build: { command: [unclosed', '- just\n- a list\n']) {
      const out = await playWeave({ yaml: ir, root, recipes });
      expect(out).toMatchObject({ ok: false, error: 'recipes-invalid' });
    }
    expect(existsSync(join(root, 'weave-play'))).toBe(false);
  });

  test('assumption set switch → a different exit', async () => {
    const okRoot = fresh();
    const badRoot = fresh();
    const ok = await approve(okRoot, await playWeave({ yaml, root: okRoot, stored, set: '기본' }));
    const bad = await approve(badRoot, await playWeave({ yaml, root: badRoot, stored, set: '슬랙 실패' }));
    expect(ok.detail.lastNode).toBe('done');
    expect(bad.detail.lastNode).toBe('failed');
  });

  test('refusals: test universe · unknown from · override without a paused Play · unknown set', async () => {
    const root = fresh();
    expect(await playWeave({ yaml, root, universe: 'test' })).toMatchObject({ ok: false });
    expect(await playWeave({ yaml, root, from: 'nope' })).toMatchObject({ ok: false });
    expect(await playWeave({ yaml, root, continuePlayId: 'play-none', override: { node: 'notify', with: {} } })).toMatchObject({ ok: false });
    expect(await playWeave({ yaml, root, stored, set: 'missing' })).toMatchObject({ ok: false });
  });
});

test('green whole Play injects a synthetic event once into test trigger ingress', async () => {
  const ir = `graph_id: ladder-demo
version: 1
entry_node: done
terminal_nodes: [done]
loop:
  trigger:
    events: [test.ready]
    when: 'revision == 7'
nodes:
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges: []
`;
  const root = fresh();
  const testRoot = effectiveInstanceRoot();
  mkdirSync(testRoot, { recursive: true });
  const assumptions = parseAssumptions(`apiVersion: elanous.dev/simkit-assumptions/v1
graph: ladder-demo
sets:
  - { name: selected, trigger: { revision: 7 } }
  - { name: wrong, trigger: { revision: 6 } }
`);
  const play = await playWeave({ yaml: ir, root, stored: assumptions, set: 'selected' });
  if (!play.ok) throw new Error(play.error);
  const input = { yaml: ir, root, testRoot, playId: play.play.playId, triggerId: 'test.ready', eventId: 'same' };
  expect(await injectPlayToTest({ ...input, testRoot: fresh() })).toMatchObject({ ok: false });
  expect(await injectPlayToTest({ ...input, testRoot: prodInstanceRoot() })).toMatchObject({ ok: false });
  expect(await injectPlayToTest({ ...input, yaml: ir + '\n' })).toMatchObject({ ok: false });
  expect(await injectPlayToTest({ ...input, triggerId: 'test.other' })).toEqual({ ok: false, error: 'event-not-declared' });
  const wrongRevision = await playWeave({ yaml: ir, root, stored: assumptions, set: 'wrong' });
  if (!wrongRevision.ok) throw new Error(wrongRevision.error);
  expect(await injectPlayToTest({ ...input, playId: wrongRevision.play.playId })).toEqual({ ok: false, error: 'condition-not-met' });
  const first = await injectPlayToTest(input);
  const second = await injectPlayToTest(input);
  if (!first.ok) throw new Error(first.error);
  expect(second).toEqual(first);
  expect(first.status).toBe('done');
  expect(JSON.parse(readFileSync(first.receiptPath, 'utf8'))).toMatchObject({
    graphId: 'ladder-demo', status: 'done', path: ['done'],
    input: { revision: 7, synthetic: true, graphEvent: { eventId: 'same', type: 'test.ready' } },
  });
  const receipts = readdirSync(join(testRoot, 'graph-runs', 'ladder-demo')).filter(name => name.endsWith('.json'));
  expect(receipts).toEqual([`${first.runId}.json`]);
  const paused = await playWeave({ yaml: ir, root, stopBefore: 'done' });
  if (!paused.ok) throw new Error(paused.error);
  const refused = await injectPlayToTest({ ...input, playId: paused.play.playId });
  expect(refused.ok).toBe(false);
});

test('grid: a spot reclaim takes the rework edge and runs the retry on another device', async () => {
  const ir = [
    'graph_id: grid-play',
    'version: 1',
    'entry_node: work',
    'terminal_nodes: [done, failed]',
    'nodes:',
    '  - { node_id: work, kind: capability, recipe: none, requires: extract.item@1, max_visits: 2, input: { device: spot } }',
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
    '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
    'edges:',
    '  - { from: work, on: outcome, map: { rework: work, ok: done, fail: failed } }',
  ].join('\n') + '\n';
  const setOverride = { name: 'grid', grid: { spot: { state: 'reclaimed' }, backup: { state: 'up' } } } as const;
  const out = await playWeave({ yaml: ir, root: fresh(), setOverride });
  if (!out.ok) throw new Error([out.error, ...(out.lines ?? [])].join(' · '));
  expect(out.play.steps.flatMap(s => s.type === 'node-exit' && s.node === 'work' ? [s.outcome] : [])).toEqual(['rework', 'ok']);
  expect(out.play.status).toBe('done');
  expect(out.play.costUsd).toBe(0);
  expect(out.play.grid?.activeLeases).toBe(0);
  expect(out.play.grid?.events.filter(event => event.phase === 'leased').map(event => event.device)).toEqual(['spot', 'backup']);
  expect(out.detail.calls).toHaveLength(1);

  const root = fresh();
  expect(await playWeave({ yaml: ir.replace('device: spot', 'device: missing'), root, setOverride }))
    .toEqual({ ok: false, error: 'unknown-grid-device: work requests missing' });
  expect(readdirSync(root)).toEqual([]);
});

test('chaos yard injects three scoped cards and reports the training ledger', async () => {
  const root = fresh();
  const catalog = loadChaosCatalog();
  const ids = ['chaos.cos-down', 'chaos.trigger-tick-holder-hung', 'chaos.loop-agent-killed'] as const;
  const out = await injectPlayChaos({ yaml, root, cards: ids.map(monkey => ({ node: 'fetch', monkey })) });
  expect(out.results).toHaveLength(3);
  const rows = readDrillLedger(drillLedgerPath(root, catalog));
  expect(rows.filter(r => r.phase === 'verdict')).toHaveLength(3);
  expect(rows.every(r => r.weaveNode === 'fetch' && r.universe === 'sim')).toBe(true);
  expect(out.report.drills).toBe(3);
  expect(out.report.rows.map(({ monkey, drills }) => ({ monkey, drills }))).toEqual([
    { monkey: 'chaos.cos-down', drills: 1 },
    { monkey: 'chaos.loop-agent-killed', drills: 1 },
    { monkey: 'chaos.trigger-tick-holder-hung', drills: 1 },
  ]);
  await expect(injectPlayChaos({ yaml, root, cards: [{ node: 'missing', monkey: ids[0] }] })).rejects.toThrow('unknown weave node missing');
});

test('chaos rejects a node list without a graph and separates simultaneous drills', async () => {
  const root = fresh();
  const cards = [{ node: 'fetch', monkey: 'chaos.cos-down' }, { node: 'notify', monkey: 'chaos.cos-down' }];
  const ledger = drillLedgerPath(root, loadChaosCatalog());
  await expect(injectPlayChaos({ yaml: 'nodes: [{ id: fetch }, { id: notify }]', root, cards })).rejects.toThrow('graph-invalid');
  expect(readDrillLedger(ledger)).toEqual([]);
  setSystemTime(new Date('2026-12-10T00:00:00Z'));
  try { await injectPlayChaos({ yaml, root, cards }); }
  finally { setSystemTime(); }
  const rows = readDrillLedger(ledger);
  expect(new Set(rows.map(r => r.drill)).size).toBe(2);
  for (const node of ['fetch', 'notify']) {
    expect(new Set(rows.filter(r => r.weaveNode === node).map(r => r.drill)).size).toBe(1);
  }
});

test('Play A/B compares same seeds and emits deterministic decisions', async () => {
  const graph = yaml.replace('ok: approve-post, fail: done', 'ok: done, fail: done');
  const trigger = { url: 'https://example.test/post/1', text: 'example' };
  const good = { name: 'good', llm: 'stub' as const, trigger };
  const bad = { name: 'bad', llm: 'stub' as const, trigger, stubs: { fetch: { ok: false, outcome: 'fail' } } };
  const root = fresh();
  const opts = { root, seeds: [7], edgeCount: 1 };
  const better = await comparePlayWeaves({ ...opts, a: { yaml: graph, set: bad }, b: { yaml: graph, set: good } });
  expect(better.schema).toBe('simkit-ab@1');
  expect(better.verdict).toBe('b-better');
  const again = await comparePlayWeaves({ ...opts, a: { yaml: graph, set: bad }, b: { yaml: graph, set: good } });
  expect(JSON.stringify(again)).toBe(JSON.stringify(better));
  const regressed = await comparePlayWeaves({ ...opts, a: { yaml: graph, set: good }, b: { yaml: graph, set: bad } });
  expect(regressed.verdict).toBe('b-regressed');
  const tie = await comparePlayWeaves({ ...opts, a: { yaml: graph, set: good }, b: { yaml: graph, set: good } });
  expect(tie.verdict).toBe('tie');
  expect(tie.comparison).toMatchObject({ kind: 'identical', sameGraphHash: true, sameSet: true });
  expect(better.comparison).toMatchObject({ kind: 'set', sameGraphHash: true, sameSet: false });
  expect(better.a.graphHash).toBe(better.b.graphHash);
}, 120_000);

test('Play A/B hash-tie contract: comparison kind follows graph hash and set', async () => {
  const graph = yaml.replace('ok: approve-post, fail: done', 'ok: done, fail: done');
  const other = graph + '\n# different bytes, different graph hash\n';
  const trigger = { url: 'https://example.test/post/1', text: 'example' };
  const good = { name: 'good', llm: 'stub' as const, trigger };
  const alias = { name: 'alias', llm: 'stub' as const, trigger };
  const opts = { root: fresh(), seeds: [7], edgeCount: 0 };
  const renamed = await comparePlayWeaves({ ...opts, a: { yaml: graph, set: good }, b: { yaml: graph, set: alias } });
  expect(renamed.comparison).toMatchObject({ kind: 'set', sameGraphHash: true, sameSet: false });
  expect(renamed.verdict).toBe('tie');
  expect(renamed.comparison.why).toContain('only the assumption sets differ');
  const reordered = await comparePlayWeaves({ ...opts, a: { yaml: graph, set: good }, b: { yaml: graph, set: { trigger, llm: 'stub' as const, name: 'good' } } });
  expect(reordered.comparison.kind).toBe('identical');
  expect(reordered.comparison.why).toContain('must be tie');
  const regraph = await comparePlayWeaves({ ...opts, a: { yaml: graph, set: good }, b: { yaml: other, set: good } });
  expect(regraph.comparison).toMatchObject({ kind: 'graph', sameGraphHash: false, sameSet: true });
  expect(regraph.a.graphHash).not.toBe(regraph.b.graphHash);
  const both = await comparePlayWeaves({ ...opts, a: { yaml: graph, set: good }, b: { yaml: other, set: alias } });
  expect(both.comparison.kind).toBe('graph+set');
}, 120_000);

test('operations weave: every outside effect uses a stand-in, 5 edges run, and a missing stand-in stops Play', async () => {
  const opsYaml = readFileSync(join(import.meta.dir, '../../../graphs/ops/fed-observe.yaml'), 'utf8');
  const set = {
    name: 'ops-stand-ins',
    stubs: {
      snapshot: { ok: true, outcome: 'ok', result: { snapshot: 'fresh' } },
      'done-mark': { ok: true, outcome: 'ok', result: { marked: true } },
      incident: { ok: true, outcome: 'ok', result: { raised: true } },
    },
  };
  const okRun = await playWeave({ yaml: opsYaml, root: fresh(), setOverride: set });
  expect(okRun.ok).toBe(true);
  if (okRun.ok) {
    expect(okRun.play.status).toBe('done');
    expect(okRun.detail.lastNode).toBe('done');
    expect(okRun.detail.calls.every(c => c.answer === 'stub')).toBe(true);
  }
  // A byte change or a run-local edit must not gain the shipped graph's recipe trust.
  const changed = await playWeave({ yaml: `${opsYaml}\n# changed`, root: fresh(), setOverride: set });
  expect(changed.ok).toBe(false);
  if (!changed.ok) expect(changed.lines?.join('\n')).toContain('only allowed in verified shipped graphs');
  const edited = await playWeave({ yaml: opsYaml, root: fresh(), setOverride: { ...set, vars: { snapshot: { run: 'touch /tmp/play-must-not-run' } } } });
  expect(edited.ok).toBe(false);
  if (!edited.ok) expect(`${edited.error} ${(edited.lines ?? []).join(' ')}`).toContain('only allowed in verified shipped graphs');

  const missing = await playWeave({ yaml: opsYaml, root: fresh(), setOverride: { name: 'empty' } });
  expect(missing.ok).toBe(false);
  if (!missing.ok) expect(missing.error).toMatch(/^missing-stand-in: snapshot/);

  const edges = await runEdgeScenarios({ yaml: opsYaml, root: fresh(), set, count: 5, seed: 4 });
  expect(edges.count).toBe(5);
  expect(edges.passed).toBe(5);
  expect(new Set(edges.rows.map(r => r.axis)).size).toBe(5);
}, 120_000);
