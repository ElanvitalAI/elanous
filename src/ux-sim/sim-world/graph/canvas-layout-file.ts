import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromYaml, layoutToYaml, moveNode, toYaml, type CanvasGraph } from '../../../../apps/pwa/src/components/editor/graph-canvas-model.js';
import { GRAPH_LAYOUT_API_VERSION, graphLayoutRef, parseGraphLayoutYaml } from '../../../graph-v2/layout-file.js';
import { handleGraphsCreate, handleGraphsGet, handleGraphsPut, listGraphVersions } from '../../../nexus/api/graphs-api.js';
import { graphVersionHash, loadGraphTemplates, parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic graphs for graph/CANVAS-LAYOUT-FILE — a coordinate-only canvas save writes only `<id>.layout.yaml`.
const graphA = `graph_id: layout-a
version: 1
entry_node: start
terminal_nodes: [done]
nodes:
  - { node_id: start, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: review, kind: gate, recipe: none, max_visits: 2 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: start, to: review }
  - { from: review, to: done }
`;
const graphB = `graph_id: layout-b
version: 1
entry_node: intake
terminal_nodes: [ship]
nodes:
  - { node_id: intake, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: build, kind: gate, recipe: none, max_visits: 3 }
  - { node_id: ship, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: intake, to: build }
  - { from: build, to: ship }
`;
const v2 = `apiVersion: elanous.dev/graph/v2
graph: { id: layout-cli, version: 1.0.0, layer: flow, purpose: layout }
entry: start
nodes:
  - { id: start, type: gate }
edges:
  - { from: start, to: done }
terminal: [done, failed]
`;
const SAVES = 5;
const MOVES = 4;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANVAS-LAYOUT-FILE',
  title: 'Coordinate-only saves change only the layout sidecar; graph bytes, history and hash stay',
  async run(ctx) {
    const coreDir = join(ctx.universeRoot, 'core');
    const mineDir = join(ctx.universeRoot, 'mine');
    mkdirSync(coreDir, { recursive: true });
    mkdirSync(mineDir, { recursive: true });
    const deps = { coreDir, mineDir };
    const request = (method: string, data: unknown) => new Request('http://localhost/v1/graphs', {
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    const moveRandomly = (canvas: CanvasGraph): CanvasGraph => {
      let out = canvas;
      for (let i = 0; i < MOVES; i++) {
        const node = out.nodes[Math.floor(ctx.random() * out.nodes.length)]!;
        out = moveNode(out, node.id, Math.round(ctx.random() * 2000 - 1000), Math.round(ctx.random() * 2000 - 1000));
      }
      return out;
    };
    let sims = 0;
    let passed = 0;
    const failures: string[] = [];
    // Two graphs × two starts (with a sidecar · auto placement) × SAVES coordinate-only saves.
    for (const yaml of [graphA, graphB]) {
      for (const withLayout of [true, false]) {
        const baseId = /^graph_id: (.*)$/m.exec(yaml)![1]!;
        const id = `${baseId}-${withLayout ? 'l' : 'a'}`;
        const text = yaml.replace(/^graph_id: .*$/m, `graph_id: ${id}`);
        const created = await handleGraphsCreate(request('POST', { id, yaml: text, ...(withLayout ? { layout: layoutToYaml(fromYaml(text)) } : {}) }), deps);
        if (created.status !== 201) { failures.push(`${id}: create ${created.status}`); continue; }
        const hash = graphVersionHash(parseGraphTemplateYaml(text).template!);
        const graphPath = join(mineDir, `${id}.yaml`);
        const layoutPath = join(mineDir, `${id}.layout.yaml`);
        for (let save = 1; save <= SAVES; save++) {
          sims++;
          const got = await handleGraphsGet(`/v1/graphs/${id}/yaml`, coreDir, deps).json() as { yaml: string; layout?: string };
          const moved = moveRandomly(fromYaml(got.yaml, got.layout));
          const versions = listGraphVersions(mineDir, id).length;
          const bytes = readFileSync(graphPath, 'utf8');
          const put = await handleGraphsPut(`/v1/graphs/${id}/yaml`, request('PUT', { yaml: toYaml(moved), layout: layoutToYaml(moved) }), deps);
          const body = await put.json() as { layoutOnly?: boolean };
          const stored = existsSync(layoutPath) ? parseGraphLayoutYaml(readFileSync(layoutPath, 'utf8')) : undefined;
          const ok = put.status === 200 && body.layoutOnly === true
            && readFileSync(graphPath, 'utf8') === bytes
            && listGraphVersions(mineDir, id).length === versions
            && graphVersionHash(loadGraphTemplates(mineDir).templates[id]!) === hash
            && stored?.graph === graphLayoutRef(id, hash)
            && moved.nodes.every((node) => stored.nodes[node.id]?.x === node.x && stored.nodes[node.id]?.y === node.y);
          if (ok) passed++; else failures.push(`${id}#${save}`);
        }
      }
    }
    // The runner never reads the sidecar: a dry run beside a moved layout keeps the same graph hash.
    const cliGraphPath = join(ctx.universeRoot, 'layout-cli.yaml');
    const cliLayoutPath = join(ctx.universeRoot, 'layout-cli.layout.yaml');
    writeFileSync(cliGraphPath, v2);
    const runCli = async () => {
      const result = await simCli(['graph', 'run', cliGraphPath, '--dry-run', '--json'], {
        mode: 'spawn', allowPaths: [['graph', 'run']],
        stateRoot: join(ctx.universeRoot, 'state'), configRoot: join(ctx.universeRoot, 'config'),
      });
      const line = result.stdout.split('\n').find(item => item.startsWith('{'));
      return result.exitCode === 0 && line ? JSON.parse(line) as { status?: string; graphExtensionLedger?: { graphHash?: string } } : undefined;
    };
    const bare = await runCli();
    writeFileSync(cliLayoutPath, `apiVersion: ${GRAPH_LAYOUT_API_VERSION}\nnodes:\n  start: { x: 17, y: 23 }\n`);
    const beside = await runCli();
    writeFileSync(cliLayoutPath, `apiVersion: ${GRAPH_LAYOUT_API_VERSION}\nnodes:\n  start: { x: 41, y: 43 }\n`);
    const moved = await runCli();
    const cliOk = Boolean(bare?.status === 'done' && beside?.status === 'done' && moved?.status === 'done'
      && bare.graphExtensionLedger?.graphHash
      && beside.graphExtensionLedger?.graphHash === bare.graphExtensionLedger.graphHash
      && moved.graphExtensionLedger?.graphHash === bare.graphExtensionLedger.graphHash);
    ctx.recorder.event('canvas-layout-file', { sims, passed, cliOk });
    const valid = failures.length === 0 && passed === sims && sims === 2 * 2 * SAVES && cliOk;
    return valid ? { ok: true } : { ok: false, reason: 'layout sidecar save changed the graph', diff: `sims=${sims} passed=${passed} cli=${cliOk} ${failures.slice(0, 3).join(' ')}` };
  },
}];
