import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { handleGraphsGet } from '../../../nexus/api/graphs-api.js';
import { join } from 'node:path';
import { parse } from 'yaml';
import { seedCanvasGraph } from '../../../graph-v2/author/apply-history.js';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import type { SimWorldScenario } from '../types.js';

const graphId = 'weave-play-demo';
const fixtures = new URL('../../../graph-v2/play/fixtures/', import.meta.url);
const route = `/v1/graphs/${graphId}/play`;
const yaml = `graph_id: weave-play-demo
version: 1
entry_node: fetch
terminal_nodes: [done, failed]
nodes:
  - { node_id: fetch, kind: capability, recipe: none, max_visits: 1, requires: extract.item@1 }
  - { node_id: notify, kind: capability, recipe: none, max_visits: 1, requires: notify.channel@1, input: { channel: team, text: hello } }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: fetch, on: outcome, map: { ok: notify, fail: failed } }
  - { from: notify, on: outcome, map: { ok: done, fail: failed } }
`;

// Load the JSX harness at runtime since the root TypeScript program has no PWA path aliases.
interface Element {
  readonly props: Readonly<Record<string, unknown>>;
}
interface Editor {
  el(id: string): Element;
  all(id: string): Element[];
  click(element: Element): Promise<void>;
  change(element: Element, value: string): Promise<void>;
  badges(): Record<string, string>;
  unmount(): Promise<void>;
}

function snapshot(root: string) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((file) => [file, readFileSync(file, 'base64')]);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-CANVAS-OPS',
  title: 'Verify the Weave Play canvas through the real Play API',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'weave-play-canvas');
    mkdirSync(root, { recursive: true });
    const play = (method: string, pathname: string, req: Request) => handleWeavePlay(method, pathname, req, { root });
    const send = (method: string, pathname: string, body: unknown) =>
      play(method, pathname, new Request(`http://localhost${pathname}`, { method, body: JSON.stringify(body) }));
    const seed = seedCanvasGraph(readFileSync(new URL('weave-play-demo.yaml', fixtures), 'utf8'), { by: 'sim', why: 'Seed the editor graph' }, { root });
    assert.equal(seed.ok, true, JSON.stringify(seed));
    const sets = parse(readFileSync(new URL('weave-play-demo.play.yaml', fixtures), 'utf8'));
    for (const set of sets.sets) set.seed = ctx.seed;
    assert.equal((await send('PUT', `${route}/assumptions`, sets)).status, 200);

    const editor = '../../../../apps/pwa/src/components/editor/';
    const { mountEditor } = await import(new URL(`${editor}weave-play-editor-harness.tsx`, import.meta.url).href);
    const { text } = await import(new URL(`${editor}weave-play-test-harness.tsx`, import.meta.url).href);
    const mineDir = join(root, 'graph-catalog');
    mkdirSync(mineDir, { recursive: true });
    writeFileSync(join(mineDir, `${graphId}.yaml`), yaml);
    const graphs = (pathname: string) => handleGraphsGet(pathname, undefined, { mineDir });
    for (const path of ['/v1/graphs', `/v1/graphs/${graphId}`, `/v1/graphs/${graphId}/yaml`]) {
      assert.equal(graphs(path).status, 200, `real graph API: ${path}`);
    }
    const ed: Editor = await mountEditor(null, { graphId, yaml, detail: null, play, graphs });
    const click = (id: string) => ed.click(ed.el(`weave.play.${id}`));
    const change = (id: string, value: string) => ed.change(ed.el(`weave.play.${id}`), value);
    const record = (check: string) => ctx.recorder.event('graph.weave-play-canvas', { check, seed: ctx.seed });
    try {
      await click('run');
      assert.deepEqual(ed.badges(), { fetch: 'done', notify: 'done', done: 'done' }, text(ed.el('weave.play.panel')));
      assert.match(text(ed.el('weave.play.output.message')), /hello/);
      record('play-done');

      await change('target', 'notify');
      await click('from');
      assert.deepEqual(ed.badges(), { notify: 'done', done: 'done' });
      record('play-from');

      await click('stop-before');
      assert.deepEqual(ed.badges(), { fetch: 'done', notify: 'awaiting_approval' });
      await change('live-edit.value.text', 'Edited in the canvas');
      await click('live-edit.continue');
      assert.equal(ed.badges().notify, 'done');
      assert.match(text(ed.el('weave.play.output.message')), /Edited in the canvas/);
      assert.match(text(ed.el('weave.play.interventions')), /개입 1#1 notify .*Edited in the canvas/);
      record('pause-edit-continue');

      await change('set', '슬랙 실패');
      await click('run');
      assert.deepEqual(ed.badges(), { fetch: 'done', notify: 'failed', failed: 'done' });
      record('set-switch');

      await change('set', '기본');
      await click('edges.run');
      const rows = ed.all('weave.play.edge-row');
      assert.equal(rows.length, 12);
      assert.match(text(ed.el('weave.play.edge-rate')), /^\d+\/12 · \d+%$/);
      await ed.click(rows[0]!);
      assert.equal(ed.all('weave.play.show-main').length, 1);
      record('edges-12');

      const before = snapshot(root);
      for (const [request, reason] of [
        [{ universe: 'test' }, 'universe-refused: Play runs only in the sim universe in M0 (asked test)'],
        [{ from: 'missing' }, 'unknown-node: from missing is not a node of weave-play-demo'],
        [{ edges: { count: 65, seed: 1 } }, 'edge-count-over-cap: count must be 1..64 and seed ≥ 0'],
      ] as const) {
        const response = await send('POST', route, { yaml, ...request });
        assert.equal(response.status, 400);
        assert.deepEqual(await response.json(), { ok: false, error: reason });
        assert.deepEqual(snapshot(root), before);
      }
      return { ok: true };
    } finally {
      await ed.unmount();
    }
  },
}];
