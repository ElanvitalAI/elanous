import { publishGraphVersion } from '../../graph-runner/graph-publish.js';
import { loadChaosCatalog } from '../../kit/chaos-drill/catalog';
import { drillLedgerPath, readDrillLedger } from '../../kit/chaos-drill/executor';
import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { pinActiveGraph, seedCanvasGraph } from '../../graph-v2/author/apply-history.js';
import { assumptionsPath, handleWeavePlay, isWeavePlayRoute } from './weave-play-api.js';
import { WEAVE_PLAY_ROUTES, type PlayResponse } from './weave-play-wire.js';

const FIX = join(import.meta.dir, '..', '..', 'graph-v2', 'play', 'fixtures');
const yaml = readFileSync(join(FIX, 'weave-play-demo.yaml'), 'utf8');
const doc = parseYaml(readFileSync(join(FIX, 'weave-play-demo.play.yaml'), 'utf8'));
const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const req = (method: string, body?: unknown) => new Request('http://daemon/x', { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const call = async (method: string, path: string, root: string, body?: unknown) => {
  const res = await handleWeavePlay(method, path, req(method, body), { root });
  return { status: res.status, json: await res.json() as Record<string, unknown> };
};

describe('weave-play door', () => {
  test('A/B rejects invalid coverage, missing sets and mismatched graphs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'weave-play-ab-api-')); roots.push(root);
    const path = WEAVE_PLAY_ROUTES.compareAb('weave-play-demo');
    const ask = { yaml, assumptions: doc, sets: doc.sets.slice(0, 2).map((s: { name: string }) => s.name), seeds: [1], edgeCount: 1 };
    expect(isWeavePlayRoute(path)).toBe(true);
    expect((await call('POST', path, root, { ...ask, seeds: [] })).status).toBe(400);
    expect((await call('POST', path, root, { ...ask, sets: ['missing', 'other'] })).status).toBe(400);
    expect((await call('POST', path, root, { ...ask, yaml: yaml.replace('weave-play-demo', 'other') })).status).toBe(400);
    expect((await call('POST', path, root, { ...ask, edgeCount: -1 })).status).toBe(400);
  });
  test('Play validates the graph and entire card batch before any sim injection', async () => {
    const root = mkdtempSync(join(tmpdir(), 'weave-play-api-')); roots.push(root);
    const path = WEAVE_PLAY_ROUTES.play('weave-play-demo');
    const ledger = drillLedgerPath(root, loadChaosCatalog());
    const card = { node: 'fetch', monkey: 'chaos.cos-down' };
    const post = (extra: object) => call('POST', path, root, { yaml, chaosCards: [card], ...extra });
    expect((await post({ yaml: 'graph: { id: weave-play-demo }\nnodes: [{ id: fetch }]' })).json.error).toBe('graph-invalid');
    expect((await post({ universe: 'live' })).status).toBe(400);
    expect((await post({ chaosCards: [card, null] })).status).toBe(400);
    expect((await post({ chaosCards: [card, { ...card, monkey: 'unknown' }] })).status).toBe(400);
    expect(readDrillLedger(ledger)).toEqual([]);
    const result = await post({});
    expect(result.status).toBe(200);
    expect(result.json.play).toMatchObject({ chaos: { selfHealPct: 100, cards: [{ node: 'fetch', monkey: 'chaos.cos-down', verdict: 'PASS' }] } });
    expect(readDrillLedger(ledger).filter(r => r.phase === 'verdict')).toMatchObject([
      { weaveNode: 'fetch', monkey: 'chaos.cos-down', universe: 'sim', verdict: 'PASS' },
    ]);
  });

  test('routes: play · assumptions · past play are this door; run is not', () => {
    expect(isWeavePlayRoute(WEAVE_PLAY_ROUTES.play('g'))).toBe(true);
    expect(isWeavePlayRoute(WEAVE_PLAY_ROUTES.assumptions('g'))).toBe(true);
    expect(isWeavePlayRoute(WEAVE_PLAY_ROUTES.get('g', 'play-1'))).toBe(true);
    expect(isWeavePlayRoute('/v1/graphs/g/run')).toBe(false);
  });

  test('assumptions: GET default · PUT validated · stored doc played · stored graph untouched', async () => {
    const root = mkdtempSync(join(tmpdir(), 'weave-play-api-')); roots.push(root);
    const seeded = seedCanvasGraph(readFileSync(join(FIX, '../../author/fixtures/scenarios/telegram-link-to-slack.yaml'), 'utf8').replace('id: telegram-link-to-slack', 'id: weave-play-demo'), { by: 'test', why: 'seed' }, { root });
    expect(seeded.ok).toBe(true);
    const before = pinActiveGraph('weave-play-demo', { root })!;
    const empty = await call('GET', WEAVE_PLAY_ROUTES.assumptions('weave-play-demo'), root);
    expect((empty.json.sets as unknown[]).length).toBe(1);
    expect((await call('PUT', WEAVE_PLAY_ROUTES.assumptions('weave-play-demo'), root, { ...doc, sets: [{ name: 'x', llm: 'live' }] })).status).toBe(422);
    expect((await call('PUT', WEAVE_PLAY_ROUTES.assumptions('weave-play-demo'), root, doc)).json).toEqual({ ok: true });
    expect(((await call('GET', WEAVE_PLAY_ROUTES.assumptions('weave-play-demo'), root)).json.sets as unknown[]).length).toBe(2);
    const played = await call('POST', WEAVE_PLAY_ROUTES.play('weave-play-demo'), root, { set: '슬랙 실패', edges: { count: 3, seed: 1 } });
    const r = played.json as unknown as PlayResponse;
    if (!r.ok) throw new Error(r.error);
    expect(r.play.set).toBe('슬랙 실패');
    expect(r.edges?.count).toBe(3);
    const past = await call('GET', WEAVE_PLAY_ROUTES.get('weave-play-demo', r.play.playId), root);
    expect((past.json.play as { playId: string }).playId).toBe(r.play.playId);
    const after = pinActiveGraph('weave-play-demo', { root })!;
    expect(createHash('sha256').update(after.yaml).digest('hex')).toBe(createHash('sha256').update(before.yaml).digest('hex'));
    expect(after.hash).toBe(before.hash);
  }, 60_000);

  test('an IR graph with cmd: recipes and no recipes sidecar plays through the door in sim: name stubs · terminal outputs · done', async () => {
    const root = mkdtempSync(join(tmpdir(), 'weave-play-api-')); roots.push(root);
    const ir = `graph_id: ir-cmd-door\nversion: 1\nentry_node: build\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: build, kind: gate, recipe: cmd:build, max_visits: 1 }\n  - { node_id: publish, kind: gate, recipe: cmd:publish, max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: build, on: outcome, map: { ok: publish, fail: failed } }\n  - { from: publish, on: outcome, map: { ok: done, fail: failed } }\n`;
    mkdirSync(dirname(assumptionsPath('ir-cmd-door', { root })), { recursive: true });
    const r = (await call('POST', WEAVE_PLAY_ROUTES.play('ir-cmd-door'), root, { yaml: ir })).json as unknown as PlayResponse;
    if (!r.ok) throw new Error(r.error);
    expect(r.play.status).toBe('done');
    // No sidecar: both names are undeclared → one warning row each, then what the stubs printed.
    expect(r.play.outputs.map(o => [o.node, o.kind])).toEqual([['build', 'json'], ['publish', 'json'], ['build', 'terminal'], ['publish', 'terminal']]);
    expect(r.play.outputs[0]!.title).toContain('recipe 미선언: build');
    // A stored sidecar declares `build`: it resolves as declared (still never executed) — only `publish` is warned.
    writeFileSync(join(dirname(assumptionsPath('ir-cmd-door', { root })), 'ir-cmd-door.recipes.yaml'), 'build: { command: "make all" }\n');
    const r2 = (await call('POST', WEAVE_PLAY_ROUTES.play('ir-cmd-door'), root, { yaml: ir })).json as unknown as PlayResponse;
    if (!r2.ok) throw new Error(r2.error);
    expect(r2.play.status).toBe('done');
    expect(r2.play.outputs.filter(o => o.kind === 'json').map(o => o.node)).toEqual(['publish']);
    // Both declared → no warning.
    writeFileSync(join(dirname(assumptionsPath('ir-cmd-door', { root })), 'ir-cmd-door.recipes.yaml'), 'build: { command: "make all" }\npublish: { command: "make publish" }\n');
    const r3 = (await call('POST', WEAVE_PLAY_ROUTES.play('ir-cmd-door'), root, { yaml: ir })).json as unknown as PlayResponse;
    if (!r3.ok) throw new Error(r3.error);
    expect(r3.play.status).toBe('done');
    expect(r3.play.outputs.filter(o => o.kind === 'json')).toEqual([]);
  });

  test('refusals: test universe · unknown from · count over cap · id mismatch · missing graph', async () => {
    const root = mkdtempSync(join(tmpdir(), 'weave-play-api-')); roots.push(root);
    const p = WEAVE_PLAY_ROUTES.play('weave-play-demo');
    expect((await call('POST', p, root, { yaml, universe: 'test' })).status).toBe(400);
    expect((await call('POST', p, root, { yaml, from: 'nope' })).status).toBe(400);
    expect((await call('POST', p, root, { yaml, edges: { count: 100000, seed: 1 } })).status).toBe(400);
    expect((await call('POST', p, root, { yaml, edges: null })).status).toBe(400);
    expect((await call('PUT', WEAVE_PLAY_ROUTES.assumptions('weave-play-demo'), root, { ...doc, sets: [{ name: 'g', grid: { vm1: { state: 'up', extra: 1 } } }] })).status).toBe(422);
    expect((await call('POST', WEAVE_PLAY_ROUTES.play('other'), root, { yaml })).status).toBe(400);
    expect((await call('POST', p, root, {})).status).toBe(404);
    expect((await call('GET', WEAVE_PLAY_ROUTES.get('weave-play-demo', 'play-none'), root)).status).toBe(404);
  });
});

test('comparison selects published versions and refuses absent or ambiguous boards', async () => {
  const root = mkdtempSync(join(tmpdir(), 'weave-play-board-')); roots.push(root);
  const file = join(root, 'board.yaml');
  const goodYaml = yaml.replace('ok: approve-post, fail: done', 'ok: done, fail: done');
  const badYaml = goodYaml.replace('ok: done, fail: done', 'ok: failed, fail: done');
  writeFileSync(file, badYaml);
  expect(publishGraphVersion({ graphFile: file, version: '1.0.0', root }).ok).toBe(true);
  writeFileSync(file, goodYaml);
  const current = publishGraphVersion({ graphFile: file, version: '2.0.0', root });
  expect(current.ok).toBe(true);
  const set = { name: 'good', llm: 'stub', trigger: { url: 'https://example.test/post/1', text: 'example' } };
  const path = WEAVE_PLAY_ROUTES.compare('weave-play-demo');
  const ask = { a: { version: '1.0.0', set }, b: { version: 'active', set }, seeds: [7], edgeCount: 1 };
  const first = await call('POST', path, root, ask);
  expect(first.status).toBe(200);
  expect(first.json.result).toMatchObject({ schema: 'simkit-ab@1', verdict: 'b-better' });
  expect((await call('POST', path, root, { ...ask, a: { version: 'missing', set } })).status).toBe(404);
  expect((await call('POST', path, root, { ...ask, a: { version: '../outside', set } })).status).toBe(400);
  expect((await call('POST', path, root, { ...ask, a: { version: 'active', yaml: goodYaml, set } })).status).toBe(400);
  expect((await call('POST', path, root, { ...ask, seeds: [] })).status).toBe(400);
  if (!current.ok) throw new Error(current.error);
  rmSync(current.active.snapshotPath);
  expect((await call('POST', path, root, ask)).status).toBe(500);
});
