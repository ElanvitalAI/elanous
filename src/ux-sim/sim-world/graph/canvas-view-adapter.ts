import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canvasUnitKey, canvasViewAdapter, type CanvasGraphSource } from '../../../../apps/pwa/src/components/workflows/canvas-view-adapter';
import { handleDesktopElanCards } from '../../../nexus/api/desktop-elan-cards.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANVAS-VIEW-ADAPTER',
  title: 'Agent card projection and supervised unit expansion',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'canvas-scene-'));
    try {
      const id = `agent-${ctx.seed}`;
      const agent = join(root, 'agents', id);
      mkdirSync(agent, { recursive: true });
      mkdirSync(join(root, 'triggers', 'units'), { recursive: true });
      writeFileSync(join(agent, 'agent.yaml'), `apiVersion: elanous/loop-agent@3\nidentity: { id: ${id} }\nelan: {}\nsupervises: [{ graph: flow, file: triggers/flow.yaml }, { graph: v2, file: triggers/v2.yaml }]`);
      writeFileSync(join(root, 'triggers', 'flow.yaml'), `nodes: [{ node_id: ${id}, kind: subgraph, call: entry@1 }, { node_id: done, kind: gate }]\nedges: [{ from: ${id}, to: done }]`);
      writeFileSync(join(root, 'triggers', 'v2.yaml'), `apiVersion: elanous.dev/graph/v2\nnodes: [{ id: ${id}, type: store, call: entry@1 }, { id: middle, type: store, depends_on: [${id}] }]\nedges: [{ from: middle, to: done }]\nterminal: [done]`);
      writeFileSync(join(root, 'triggers', 'units', 'entry.yaml'), oldFormText(readFileSync('graphs/units/entry/entry.yaml', 'utf8'), 'graphs/units/entry/entry.yaml'));
      const response = handleDesktopElanCards(new Request('http://device'), { agentsDir: join(root, 'agents'), stateRoot: root, authorize: () => true, ownerProof: () => true, federation: true });
      const payload = await response.json() as { cards: Array<{ canvas: string; canvasGraphs: Record<string, CanvasGraphSource>; canvasUnits: Record<string, CanvasGraphSource> }> };
      const card = payload.cards[0];
      if (!card) return { ok: false, reason: 'resident card missing', diff: 'expected resident card; got none' };
      const input = { yaml: card.canvas, graphs: card.canvasGraphs, units: card.canvasUnits };
      const closedUnits = canvasViewAdapter({ ...input, scopedExpansion: { agent: true, units: [] } });
      const result = canvasViewAdapter({ ...input, scopedExpansion: { agent: true, units: [canvasUnitKey(id, 'flow', id)] } });
      const v2 = result?.graphs.find(graph => graph.id === 'v2');
      const positions = new Map(v2?.nodes.map(node => [node.id, node.position.x]));
      const actual = { closedUnits: closedUnits?.graphs.map(graph => graph.units.length), openUnits: result?.graphs.map(graph => graph.units.length), v2Edges: v2?.edges.map(edge => edge.id), v2Layout: (positions.get(id) ?? Infinity) < (positions.get('middle') ?? -Infinity) && (positions.get('middle') ?? Infinity) < (positions.get('done') ?? -Infinity), ports: result?.ports, graph: result?.graphs[0]?.id, edge: result?.graphs[0]?.edges[0]?.id, unit: result?.graphs[0]?.units[0]?.nodes[0]?.id, missing: result?.missing, invalid: canvasViewAdapter({ yaml: 'invalid: true', graphs: {} }) };
      const expected = { closedUnits: [0, 0], openUnits: [1, 0], v2Edges: [`${id}->middle`, 'middle->done'], v2Layout: true, ports: ['body', 'brain', 'browser', 'skills', 'secrets'], graph: 'flow', edge: `${id}->done`, unit: 'intake', missing: [], invalid: null };
      ctx.recorder.event('graph.canvas-view-adapter', { actual, expected });
      return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'canvas projection mismatch', diff: JSON.stringify({ actual, expected }) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
