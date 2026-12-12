/**
 * CANVAS-LAYOUT-FILE proof (0.4.12 · WORKFLOW-CANVAS §5).
 * C1 — `<graph>.layout.yaml` (graph-layout/v1) holds coordinates only, stays out of graphVersionHash, and
 *      yaml → canvas model → yaml is byte-identical in canonicalGraphJson.
 * E1 — a graph with `ext:` keys and comments → ext preserved, hash unchanged.
 * U1 — sweep over every repo graph (graphs/** ⊕ plugins/*\/graph*\/**) → lossless = all.
 * SIM — coordinate-only saves (with and without an existing sidecar) change only the sidecar; graph bytes,
 *       version history and hash stay — several graphs × seeds × random moves.
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { addNode, fromYaml, layoutToYaml, moveNode, toYaml, type CanvasGraph } from '../../apps/pwa/src/components/editor/graph-canvas-model';
import { canonicalGraphJson, graphVersionHash, loadGraphTemplates, parseGraphTemplateYaml, type GraphTemplateSpec } from '../self-implement/graph-yaml';
import { handleGraphsCreate, handleGraphsGet, handleGraphsPut, listGraphVersions } from '../nexus/api/graphs-api';
import {
  GRAPH_LAYOUT_API_VERSION, graphLayoutMatches, graphLayoutRef, parseGraphLayoutYaml, stampGraphLayoutYaml, stringifyGraphLayoutYaml,
} from './layout-file';
import { graphLayoutRefForSource } from './layout-ref';
import { lowerGraphV2 } from './lower';

const source = `graph_id: layout-test
version: 1
entry_node: start
terminal_nodes: [start]
nodes:
  - { node_id: start, kind: gate, recipe: none, max_visits: 1 }
edges: []
`;
const layout = `apiVersion: ${GRAPH_LAYOUT_API_VERSION}\nnodes:\n  start: { x: 17, y: 23 }\n`;

/** mulberry32 — a seeded PRNG so every simulated move is reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomMoves(canvas: CanvasGraph, seed: number, moves: number): CanvasGraph {
  const next = rng(seed);
  let out = canvas;
  for (let i = 0; i < moves && out.nodes.length > 0; i++) {
    const node = out.nodes[Math.floor(next() * out.nodes.length)]!;
    out = moveNode(out, node.id, Math.round(next() * 4000 - 2000), Math.round(next() * 4000 - 2000));
  }
  return out;
}

/** Same graph = same canonical JSON of the raw document (ext: included) ⊕ same loader hash. */
function semanticHash(text: string, label: string): string | null {
  const raw = parseYaml(text) as { apiVersion?: unknown } | null;
  if (raw?.apiVersion === 'elanous.dev/graph/v2') {
    const lowered = lowerGraphV2(text, { label });
    return lowered.template ? graphVersionHash(lowered.template) : null;
  }
  const parsed = parseGraphTemplateYaml(text, label);
  return parsed.template ? graphVersionHash(parsed.template) : null;
}

function repoGraphs(): Array<{ path: string; text: string; raw: Record<string, unknown>; v2: boolean }> {
  const paths = [...new Set([
    ...new Bun.Glob('graphs/**/*.{yaml,yml}').scanSync('.'),
    ...new Bun.Glob('plugins/*/graph*/**/*.{yaml,yml}').scanSync('.'),
  ])].sort();
  const out: Array<{ path: string; text: string; raw: Record<string, unknown>; v2: boolean }> = [];
  for (const path of paths) {
    const text = readFileSync(path, 'utf8');
    let raw: unknown;
    try { raw = parseYaml(text); } catch { continue; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const v2 = (raw as { apiVersion?: unknown }).apiVersion === 'elanous.dev/graph/v2';
    if (!v2 && typeof (raw as { graph_id?: unknown }).graph_id !== 'string') continue;
    out.push({ path, text, raw: raw as Record<string, unknown>, v2 });
  }
  return out;
}

describe('graph-layout/v1 schema (C1)', () => {
  test('coordinates, w, collapsed, groups, notes and viewport round trip; the graph binding is <id>@<12 hex>', () => {
    const full = stringifyGraphLayoutYaml({
      apiVersion: GRAPH_LAYOUT_API_VERSION, graph: graphLayoutRef('g', 'abcdef0123456789'),
      nodes: { b: { x: 1, y: 2, w: 240, collapsed: true }, a: { x: -3.5, y: 4 } },
      groups: [{ id: 'intake', label: 'Intake', nodes: ['a', 'b'], collapsed: false }],
      notes: [{ id: 'n1', x: 5, y: 6, text: 'why this path' }],
      viewport: { x: 10, y: 20, zoom: 0.75 },
    });
    const parsed = parseGraphLayoutYaml(full);
    expect(parsed.graph).toBe('g@abcdef012345');
    expect(Object.keys(parsed.nodes)).toEqual(['a', 'b']); // sorted → stable diff
    expect(stringifyGraphLayoutYaml(parsed)).toBe(full);
    expect(graphLayoutMatches(parsed, 'g@abcdef012345')).toBe(true);
    expect(graphLayoutMatches(parseGraphLayoutYaml(stampGraphLayoutYaml(full, 'g@000000000000')), 'g@abcdef012345')).toBe(false);
  });

  test('the pre-contract spelling (schema: graph-layout/v1 · #45225) is read, never written', () => {
    const old = parseGraphLayoutYaml('schema: graph-layout/v1\nnodes: { a: { x: 3, y: 4 } }\n');
    expect(old).toEqual({ apiVersion: GRAPH_LAYOUT_API_VERSION, nodes: { a: { x: 3, y: 4 } } });
    expect(stringifyGraphLayoutYaml(old)).toContain(`apiVersion: ${GRAPH_LAYOUT_API_VERSION}`);
    expect(stringifyGraphLayoutYaml(old)).not.toContain('schema:');
    expect(() => parseGraphLayoutYaml('schema: graph-layout/v1\napiVersion: elanous.dev/graph/v2\nnodes: {}\n')).toThrow();
  });

  test('both graph spellings round-trip: bare id (unbound) and id@hash12 (bound); a given order keeps node order', () => {
    for (const graph of ['digest', 'digest@0123456789ab']) {
      const text = stringifyGraphLayoutYaml({ apiVersion: GRAPH_LAYOUT_API_VERSION, graph, nodes: { b: { x: 1, y: 2 }, a: { x: 3, y: 4, w: 200 } } }, ['b', 'a']);
      expect(Object.keys(parseGraphLayoutYaml(text).nodes)).toEqual(['b', 'a']);
      expect(parseGraphLayoutYaml(text).graph).toBe(graph);
      expect(stringifyGraphLayoutYaml(parseGraphLayoutYaml(text), ['b', 'a'])).toBe(text);
    }
    expect(Object.keys(parseGraphLayoutYaml(stringifyGraphLayoutYaml({ apiVersion: GRAPH_LAYOUT_API_VERSION, nodes: { b: { x: 1, y: 2 }, a: { x: 3, y: 4 } } })).nodes)).toEqual(['a', 'b']);
  });

  test('a node id `__proto__` is an own key (no prototype write) and survives parse → stringify → parse', () => {
    const text = `apiVersion: ${GRAPH_LAYOUT_API_VERSION}\nnodes:\n  __proto__: { x: 7, y: 8 }\n  a: { x: 1, y: 2 }\n`;
    const parsed = parseGraphLayoutYaml(text);
    expect(Object.keys(parsed.nodes)).toEqual(['__proto__', 'a']);
    expect(Object.getOwnPropertyDescriptor(parsed.nodes, '__proto__')?.value).toEqual({ x: 7, y: 8 });
    const again = parseGraphLayoutYaml(stringifyGraphLayoutYaml(parsed, Object.keys(parsed.nodes)));
    expect(Object.getOwnPropertyDescriptor(again.nodes, '__proto__')?.value).toEqual({ x: 7, y: 8 });
  });

  test('the PWA v2 canvas sidecar (#45360 · bare graph id · extras) reads here as an unbound layout', () => {
    const fromPwa = `apiVersion: ${GRAPH_LAYOUT_API_VERSION}\ngraph: telegram-to-slack\nnodes:\n  fetch: { x: 1, y: 2 }\nviewport: { x: 0, y: 0, zoom: 1 }\n`;
    const parsed = parseGraphLayoutYaml(fromPwa);
    expect(parsed.nodes.fetch).toEqual({ x: 1, y: 2 });
    expect(graphLayoutMatches(parsed, 'telegram-to-slack@0123456789ab')).toBe(false);
    expect(parseGraphLayoutYaml(stampGraphLayoutYaml(fromPwa, 'telegram-to-slack@0123456789ab')).graph).toBe('telegram-to-slack@0123456789ab');
  });

  test('anything with execution meaning or a malformed coordinate is rejected', () => {
    const bad = [
      `apiVersion: ${GRAPH_LAYOUT_API_VERSION}\nnodes: { start: { x: 17, y: 23, recipe: evil } }`,
      `apiVersion: ${GRAPH_LAYOUT_API_VERSION}\nnodes: { start: { x: .inf, y: 23 } }`,
      `apiVersion: ${GRAPH_LAYOUT_API_VERSION}\nnodes: {}\nedges: []`,
      `apiVersion: ${GRAPH_LAYOUT_API_VERSION}\ngraph: g@xyz\nnodes: {}`,
      `apiVersion: ${GRAPH_LAYOUT_API_VERSION}\ngraph: 'g x'\nnodes: {}`,
      `apiVersion: ${GRAPH_LAYOUT_API_VERSION}\nnodes: {}\ngroups: [{ id: u, nodes: [a], when: x }]`,
      `apiVersion: ${GRAPH_LAYOUT_API_VERSION}\nnodes: {}\nviewport: { x: 0, y: 0, zoom: 0 }`,
    ];
    for (const text of bad) expect(() => parseGraphLayoutYaml(text)).toThrow();
  });
});

describe('canvas ⊕ sidecar (C1)', () => {
  test('moved coordinates live in the sidecar; the graph bytes and hash do not move', () => {
    const before = parseGraphTemplateYaml(source).template!;
    const canvas = moveNode(fromYaml(source, layout), 'start', 41, 43);
    expect(fromYaml(source, layout).nodes[0]).toMatchObject({ x: 17, y: 23 });
    expect(toYaml(canvas)).toBe(source);
    expect(graphVersionHash(parseGraphTemplateYaml(toYaml(canvas)).template!)).toBe(graphVersionHash(before));
    expect(fromYaml(toYaml(canvas), layoutToYaml(canvas)).nodes[0]).toMatchObject({ x: 41, y: 43 });
    // A semantic edit still reaches the YAML (the passthrough is only for coordinate-only changes).
    expect(toYaml({ ...canvas, graphId: 'renamed' })).not.toBe(source);
  });

  test('w · collapsed · groups · notes · viewport survive a canvas round trip', () => {
    const rich = `apiVersion: ${GRAPH_LAYOUT_API_VERSION}\ngraph: layout-test@0123456789ab\nnodes:\n  start: { x: 1, y: 2, w: 300, collapsed: true }\n  gone: { x: 9, y: 9 }\ngroups:\n  - { id: u, nodes: [start] }\nnotes:\n  - { id: n, x: 0, y: 0, text: hi }\nviewport: { x: 1, y: 1, zoom: 2 }\n`;
    const out = parseGraphLayoutYaml(layoutToYaml(moveNode(fromYaml(source, rich), 'start', 5, 6)));
    expect(out.nodes).toEqual({ start: { x: 5, y: 6, w: 300, collapsed: true } }); // stale id dropped
    expect(out.graph).toBe('layout-test@0123456789ab');
    expect(out.groups).toEqual([{ id: 'u', nodes: ['start'] }]);
    expect(out.notes).toEqual([{ id: 'n', x: 0, y: 0, text: 'hi' }]);
    expect(out.viewport).toEqual({ x: 1, y: 1, zoom: 2 });
  });

  test('graph loader ignores coordinate sidecars (hash unchanged with, without and after a move)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'canvas-layout-'));
    try {
      writeFileSync(join(dir, 'layout-test.yaml'), source);
      const before = loadGraphTemplates(dir);
      writeFileSync(join(dir, 'layout-test.layout.yaml'), layout);
      const after = loadGraphTemplates(dir);
      expect(after).toEqual(before);
      const hash = graphVersionHash(before.templates['layout-test']!);
      writeFileSync(join(dir, 'layout-test.layout.yaml'), layout.replace('x: 17', 'x: 41'));
      expect(graphVersionHash(loadGraphTemplates(dir).templates['layout-test']!)).toBe(hash);
      expect(fromYaml(source).nodes[0]).toMatchObject({ x: 40, y: 40 }); // no sidecar → auto placement
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('E1 — ext: keys and comments', () => {
  const v2 = `# graph header comment
apiVersion: elanous.dev/graph/v2
graph: { id: ext-test, version: 1.0.0, layer: flow, purpose: layout }
ext:
  canvas.vendor: { theme: dusk }   # bundle ext
entry: start
nodes:
  # node comment
  - id: start
    type: gate
    ext: { vendor.note: keep-me }
  - { id: review, type: gate }
edges:
  - { from: start, to: review, ext: { vendor.edge: 1 } }
  - { from: review, to: done }
terminal: [done, failed]
`;
  test('ext survives, comments survive, IR hash unchanged across random coordinate moves', () => {
    const before = lowerGraphV2(v2, { label: 'ext-test' });
    expect(before.errors).toEqual([]);
    const hash = graphVersionHash(before.template!);
    for (let seed = 1; seed <= 10; seed++) {
      const moved = randomMoves(fromYaml(v2), seed, 6);
      const written = toYaml(moved);
      expect(written).toBe(v2); // bytes — comments included
      expect(canonicalGraphJson(parseYaml(written) as GraphTemplateSpec)).toBe(canonicalGraphJson(parseYaml(v2) as GraphTemplateSpec));
      const after = lowerGraphV2(written, { label: 'ext-test' });
      expect(graphVersionHash(after.template!)).toBe(hash);
      expect(after.ledgerExtensions?.ext).toEqual(before.ledgerExtensions?.ext);
      const restored = fromYaml(written, layoutToYaml(moved));
      expect(restored.nodes.map(({ x, y }) => [x, y])).toEqual(moved.nodes.map(({ x, y }) => [x, y]));
    }
    expect(graphLayoutRefForSource(v2)).toBe(`ext-test@${hash.slice(0, 12)}`);
  });
});

describe('U1 — every repo graph is lossless through the canvas', () => {
  test('graphs/** ⊕ plugins/*/graph*/** sweep: yaml → canvas (random moves) → yaml is canonical-identical', () => {
    const graphs = repoGraphs();
    const SEEDS = 3;
    const lossy: string[] = [];
    let v2 = 0; let v1 = 0; let hashChecked = 0; let rounds = 0;
    for (const { path, text, raw, v2: isV2 } of graphs) {
      if (isV2) v2++; else v1++;
      const hash = semanticHash(text, path);
      for (let seed = 1; seed <= SEEDS; seed++) {
        rounds++;
        try {
          const moved = randomMoves(fromYaml(text), seed, 8);
          const written = toYaml(moved);
          if (canonicalGraphJson(parseYaml(written) as GraphTemplateSpec) !== canonicalGraphJson(raw as unknown as GraphTemplateSpec)) { lossy.push(`${path}#${seed}: canonical changed`); continue; }
          // IR/loader hash on the first seed (lowering is the slow part); later seeds are canonical-checked above.
          if (hash !== null && seed === 1) {
            if (semanticHash(written, path) !== hash) { lossy.push(`${path}#${seed}: hash changed`); continue; }
            hashChecked++;
          }
          const restored = fromYaml(written, layoutToYaml(moved));
          if (restored.nodes.some((node, i) => node.x !== moved.nodes[i]!.x || node.y !== moved.nodes[i]!.y)) lossy.push(`${path}#${seed}: coordinates changed`);
        } catch (error) { lossy.push(`${path}#${seed}: ${String(error)}`); }
      }
    }
    // Observation line for the PR table (graph count · lossless count).
    console.log(`[CANVAS-LAYOUT-FILE U1] graphs=${graphs.length} (v1=${v1} v2=${v2}) rounds=${rounds} lossless=${rounds - lossy.length} lossy=${lossy.length} hashChecked=${hashChecked}`);
    expect(graphs.length).toBeGreaterThan(50);
    expect(v2).toBeGreaterThan(0);
    expect(lossy).toEqual([]);
  }, 180_000); // full repo sweep with lowering
});

describe('SIM — coordinate-only saves change only the sidecar', () => {
  test('graphs × seeds × random moves, with and without an existing layout file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'graph-layout-sim-'));
    const coreDir = join(root, 'core');
    const mineDir = join(root, 'mine');
    mkdirSync(coreDir);
    mkdirSync(mineDir);
    const deps = { coreDir, mineDir };
    const request = (method: string, payload: unknown) => new Request('http://localhost/v1/graphs', {
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    const GRAPHS = 6; const SEEDS = 5; const MOVES = 4;
    let sims = 0; let passed = 0;
    const failures: string[] = [];
    try {
      // Synthetic «mine» graphs: repo v1 graphs re-declared under fresh ids (the API owns v1 «mine» graphs).
      const picked = repoGraphs().filter((g) => !g.v2 && parseGraphTemplateYaml(g.text, g.path).errors.length === 0).slice(0, GRAPHS);
      expect(picked.length).toBe(GRAPHS);
      for (const [index, graph] of picked.entries()) {
        for (const withLayout of [true, false]) {
          const id = `sim-layout-${index}-${withLayout ? 'l' : 'a'}`;
          const yaml = graph.text.replace(/^graph_id:.*$/m, `graph_id: ${id}`);
          const created = await handleGraphsCreate(request('POST', { id, yaml, ...(withLayout ? { layout: layoutToYaml(fromYaml(yaml)) } : {}) }), deps);
          if (created.status !== 201) { failures.push(`${id}: create ${created.status} ${await created.text()}`); continue; }
          const graphPath = join(mineDir, `${id}.yaml`);
          const layoutPath = join(mineDir, `${id}.layout.yaml`);
          const hash = graphVersionHash(parseGraphTemplateYaml(yaml).template!);
          for (let seed = 1; seed <= SEEDS; seed++) {
            sims++;
            const got = await handleGraphsGet(`/v1/graphs/${id}/yaml`, coreDir, deps).json() as { yaml: string; layout?: string };
            const hadLayout = existsSync(layoutPath);
            if (hadLayout !== (withLayout || seed > 1)) { failures.push(`${id}#${seed}: sidecar presence`); continue; }
            const moved = randomMoves(fromYaml(got.yaml, got.layout), seed * 7919 + index, MOVES);
            const versionsBefore = listGraphVersions(mineDir, id).length;
            const graphBytesBefore = readFileSync(graphPath, 'utf8');
            const saved = await handleGraphsPut(`/v1/graphs/${id}/yaml`, request('PUT', { yaml: toYaml(moved), layout: layoutToYaml(moved) }), deps);
            const savedBody = await saved.json() as { layoutOnly?: boolean };
            const stored = parseGraphLayoutYaml(readFileSync(layoutPath, 'utf8'));
            const ok = saved.status === 200 && savedBody.layoutOnly === true
              && readFileSync(graphPath, 'utf8') === graphBytesBefore
              && listGraphVersions(mineDir, id).length === versionsBefore
              && graphVersionHash(loadGraphTemplates(mineDir).templates[id]!) === hash
              && stored.graph === graphLayoutRef(id, hash)
              && moved.nodes.every((node) => stored.nodes[node.id]?.x === node.x && stored.nodes[node.id]?.y === node.y);
            if (ok) passed++; else failures.push(`${id}#${seed}: status=${saved.status} layoutOnly=${savedBody.layoutOnly}`);
          }
        }
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
    console.log(`[CANVAS-LAYOUT-FILE SIM] graphs=${GRAPHS} modes=2(with-layout,auto) seeds=${SEEDS} moves=${MOVES} sims=${sims} passed=${passed}`);
    expect(failures).toEqual([]);
    expect(sims).toBe(GRAPHS * 2 * SEEDS);
    expect(passed).toBe(sims);
  }, 120_000); // 60 API saves with loader re-reads

  test('graph API: semantic save versions the graph; a broken sidecar never blocks reading; null removes it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'graph-layout-api-'));
    const coreDir = join(root, 'core');
    const mineDir = join(root, 'mine');
    mkdirSync(coreDir);
    mkdirSync(mineDir);
    const deps = { coreDir, mineDir };
    const request = (method: string, payload: unknown) => new Request('http://localhost/v1/graphs', {
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    const get = () => handleGraphsGet('/v1/graphs/layout-test/yaml', coreDir, deps);
    try {
      expect((await handleGraphsCreate(request('POST', { id: 'layout-test', yaml: source, layout }), deps)).status).toBe(201);
      const hash = graphVersionHash(parseGraphTemplateYaml(source).template!);
      expect(parseGraphLayoutYaml((await get().json()).layout).graph).toBe(graphLayoutRef('layout-test', hash));
      expect((await handleGraphsPut('/v1/graphs/layout-test/yaml', request('PUT', { yaml: source, layout: 'schema: bad' }), deps)).status).toBe(422);
      const v2Yaml = source.replace('version: 1', 'version: 2');
      const semantic = await handleGraphsPut('/v1/graphs/layout-test/yaml', request('PUT', { yaml: v2Yaml, layout }), deps);
      expect((await semantic.json()).layoutOnly).toBeUndefined();
      expect(readFileSync(join(mineDir, 'layout-test.yaml'), 'utf8')).toBe(v2Yaml);
      expect(parseGraphLayoutYaml(readFileSync(join(mineDir, 'layout-test.layout.yaml'), 'utf8')).graph)
        .toBe(graphLayoutRef('layout-test', graphVersionHash(parseGraphTemplateYaml(v2Yaml).template!)));
      writeFileSync(join(mineDir, 'layout-test.layout.yaml'), 'nodes: [broken');
      const tolerant = await get().json();
      expect(tolerant.yaml).toBe(v2Yaml);
      expect(tolerant.layout).toBeUndefined();
      expect(typeof tolerant.layoutError).toBe('string');
      expect((await handleGraphsPut('/v1/graphs/layout-test/yaml', request('PUT', { yaml: v2Yaml, layout: null }), deps)).status).toBe(200);
      expect(existsSync(join(mineDir, 'layout-test.layout.yaml'))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('PWA path — load → move → save → reload over the real API handlers', () => {
  test('the editor save path sends the sidecar; reload restores coordinates; graph bytes and versions stay', async () => {
    const root = mkdtempSync(join(tmpdir(), 'graph-layout-pwa-'));
    const coreDir = join(root, 'core');
    const mineDir = join(root, 'mine');
    mkdirSync(coreDir);
    mkdirSync(mineDir);
    const deps = { coreDir, mineDir };
    const call = async (response: Response | Promise<Response>) => {
      const res = await response;
      const body = await res.json();
      if (res.status >= 400) throw new Error(`${res.status} ${JSON.stringify(body)}`);
      return body;
    };
    const json = (method: string, payload: unknown) => new Request('http://localhost/v1/graphs', {
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    // Same request bodies the PWA nexus client builds (client.ts putRunGraphYaml / createRunGraph · graph-canvas-save passes `layout`;
    // the PWA side is pinned in apps/pwa GraphEditor.test.tsx).
    const client = {
      createRunGraph: (id: string, yaml: string, layout?: string) => call(handleGraphsCreate(json('POST', { id, yaml, ...(layout === undefined ? {} : { layout }) }), deps)),
      putRunGraphYaml: (id: string, yaml: string, layout?: string) => call(handleGraphsPut(`/v1/graphs/${id}/yaml`, json('PUT', { yaml, ...(layout === undefined ? {} : { layout }) }), deps)),
    };
    const getYaml = () => call(handleGraphsGet('/v1/graphs/layout-test/yaml', coreDir, deps)) as Promise<{ yaml: string; layout?: string; layoutStale?: boolean }>;
    try {
      await client.createRunGraph('layout-test', source);
      const graphPath = join(mineDir, 'layout-test.yaml');
      for (let seed = 1; seed <= 5; seed++) {
        const loaded = await getYaml();
        const moved = randomMoves(fromYaml(loaded.yaml, loaded.layout), seed, 3);
        const versions = listGraphVersions(mineDir, 'layout-test').length;
        expect(await client.putRunGraphYaml('layout-test', toYaml(moved), layoutToYaml(moved))).toMatchObject({ saved: true, layoutOnly: true });
        expect(readFileSync(graphPath, 'utf8')).toBe(source);
        expect(listGraphVersions(mineDir, 'layout-test').length).toBe(versions);
        const reloaded = await getYaml();
        expect(reloaded.layoutStale).toBeUndefined();
        expect(fromYaml(reloaded.yaml, reloaded.layout).nodes.map(({ x, y }) => [x, y])).toEqual(moved.nodes.map(({ x, y }) => [x, y]));
      }
      // A semantic edit makes the stored sidecar stale until the next save re-binds it.
      const before = await getYaml();
      const edited = addNode(fromYaml(before.yaml, before.layout), { kind: 'gate', recipe: 'none', x: 100, y: 100 }).graph;
      writeFileSync(graphPath, toYaml(edited)); // hand edit outside the canvas
      expect((await getYaml()).layoutStale).toBe(true);
      // The canvas save of the (already on disk) graph is layout-only and re-binds the sidecar to the current hash.
      expect((await client.putRunGraphYaml('layout-test', toYaml(edited), layoutToYaml(edited))).layoutOnly).toBe(true);
      expect((await getYaml()).layoutStale).toBeUndefined();
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);

  test('a mine graph with no version history: a coordinate save writes only the sidecar (no graph write · no version)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'graph-layout-nohist-'));
    const coreDir = join(root, 'core');
    const mineDir = join(root, 'mine');
    mkdirSync(coreDir);
    mkdirSync(mineDir);
    const deps = { coreDir, mineDir };
    try {
      writeFileSync(join(mineDir, 'layout-test.yaml'), source); // hand-placed, never saved through the API
      expect(listGraphVersions(mineDir, 'layout-test')).toEqual([]);
      const res = await handleGraphsPut('/v1/graphs/layout-test/yaml', new Request('http://localhost/v1/graphs', {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ yaml: source, layout }),
      }), deps);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ layoutOnly: true, version: null });
      expect(readFileSync(join(mineDir, 'layout-test.yaml'), 'utf8')).toBe(source);
      expect(listGraphVersions(mineDir, 'layout-test')).toEqual([]);
      expect(existsSync(join(mineDir, 'layout-test.layout.yaml'))).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a v2 graph opens on the canvas but a semantic edit is refused, never written as a v1 skeleton', () => {
    const v2 = `apiVersion: elanous.dev/graph/v2\ngraph: { id: v2-guard, version: 1.0.0, layer: flow, purpose: layout }\nentry: start\nnodes:\n  - { id: start, type: gate }\nedges:\n  - { from: start, to: done }\nterminal: [done, failed]\n`;
    const canvas = fromYaml(v2);
    expect(canvas.graphId).toBe('v2-guard');
    expect(canvas.nodes[0]).toMatchObject({ id: 'start', kind: 'gate' });
    expect(toYaml(moveNode(canvas, 'start', 9, 9))).toBe(v2);
    expect(() => toYaml(addNode(canvas, { kind: 'gate' }).graph)).toThrow('CANVAS-EDIT-DIFF');
  });
});
