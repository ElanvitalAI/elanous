import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { seedCanvasGraph } from '../../../graph-v2/author/apply-history.js';
import { handleGraphsGet } from '../../../nexus/api/graphs-api.js';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import type { PlayRequest, PlayResponse } from '../../../nexus/api/weave-play-wire.js';
import type { SimWorldScenario } from '../types.js';

const graphId = 'weave-play-demo';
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

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-49726-PROOF',
  title: 'A/B partial Play retains its recorded assumption set',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'play');
    mkdirSync(root, { recursive: true });
    const seed = seedCanvasGraph(readFileSync(new URL('../../../graph-v2/play/fixtures/weave-play-demo.yaml', import.meta.url), 'utf8'), { by: 'sim', why: 'Seed editor' }, { root });
    assert.equal(seed.ok, true, JSON.stringify(seed));
    const route = `/v1/graphs/${graphId}/play`;
    const calls: Array<{ request: PlayRequest; response: PlayResponse }> = [];
    const play = async (method: string, path: string, req: Request) => {
      const request = method === 'POST' ? await req.clone().json() as PlayRequest : undefined;
      const response = await handleWeavePlay(method, path, req, { root });
      if (request) calls.push({ request, response: await response.clone().json() as PlayResponse });
      return response;
    };
    const doc = { apiVersion: 'elanous.dev/simkit-assumptions/v1', graph: graphId, default: 'A', sets: [
      { name: 'A', vars: { notify: { text: 'Output A' } }, stubs: { 'extract.item@1': { result: { text: 'Input A' } } } },
      { name: 'B', vars: { notify: { text: 'Output B' } }, stubs: { 'extract.item@1': { result: { text: 'Input B' } } } },
    ] };
    const put = await play('PUT', `${route}/assumptions`, new Request(`http://localhost${route}/assumptions`, { method: 'PUT', body: JSON.stringify(doc) }));
    assert.equal(put.status, 200, await put.text());
    const mineDir = join(root, 'graph-catalog');
    mkdirSync(mineDir, { recursive: true });
    writeFileSync(join(mineDir, `${graphId}.yaml`), yaml);
    const graphs = (path: string) => handleGraphsGet(path, undefined, { mineDir });
    const path = '../../../../apps/pwa/src/components/editor/weave-play-editor-harness.tsx';
    const { mountEditor } = await import(new URL(path, import.meta.url).href);
    const ed = await mountEditor(null, { graphId, yaml, detail: null, play, graphs });
    try {
      await ed.click(ed.el('weave.play.ab.run'));
      assert.equal(calls.length, 2, JSON.stringify(calls));
      const [a, b] = calls;
      assert(a && b && a.response.ok && b.response.ok, JSON.stringify(calls));
      assert.equal(a.request.set, 'A');
      assert.equal(b.request.set, 'B');
      assert.notDeepEqual(a.response.play.outputs, b.response.play.outputs, 'A and B must produce distinct outputs');
      await ed.change(ed.el('weave.play.target'), 'notify');
      await ed.click(ed.el('weave.play.from'));
      const partial = calls[2];
      assert(partial, 'partial Play request missing');
      ctx.recorder.event('play.ab.partial', { a: a.response.play, b: b.response.play, request: partial.request, response: partial.response });
      assert.equal(partial.request.set, 'B');
      assert.equal(partial.request.recordedPlayId, b.response.play.playId);
      assert.equal(partial.request.from, 'notify');
      assert.equal(partial.response.ok, true, JSON.stringify(partial.response));
      const bad = await play('POST', route, new Request(`http://localhost${route}`, { method: 'POST', body: JSON.stringify({ yaml, from: 'missing', recordedPlayId: b.response.play.playId, set: 'B' }) }));
      assert.equal(bad.status, 400);
      const refused = await bad.json() as PlayResponse;
      assert.equal(refused.ok, false);
      return { ok: true };
    } finally { await ed.unmount(); }
  },
}];
