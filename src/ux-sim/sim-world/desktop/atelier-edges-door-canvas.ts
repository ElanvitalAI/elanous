import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { isIPv6 } from 'node:net';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { canvasFixture } from './atelier-canvas-run-daemon-door.js';
import { fixtureGlb } from './atelier-engine-runpod.js';
import { pngBytes } from './atelier-panel-bg-subscription.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../../graph-runner/capabilities.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { isLoopbackHost } from '../../../nexus/api/connect-info.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { canvasAppBridge } from '../../../nexus/api/atelier-canvas-run-api.js';
import { readLocalNexusToken } from '../../../nexus/local-endpoint.js';
import { appPolicy, readStudioJson, studioResultPath, writeStudioJson } from '../../../kit/studio-mcp/app-bridge.js';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import link from '../../../../graphs/policies/design-project-link.yaml';
import { elanousPolicy, runViaElanous } from '../../../../apps/desktop/src/atelier-canvas/canvas-elanous.js';
import { createCanvas, input } from '../../../../apps/desktop/src/atelier-canvas/canvas-model.js';
import { canvasRunWeave, canvasToWeave, weaveToCanvas } from '../../../../apps/desktop/src/atelier-canvas/canvas-weave.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-EDGES-DOOR-CANVAS',
  title: 'IPv6 canvas door rejects aliases and runs saved side panels with a photo and external 3D',
  async run(ctx) {
    const f = canvasFixture();
    try {
      const header = { id: 'nurion', purpose: 'fixture' };
      const photo = join(f.dir, 'nurion.png');
      const glb = join(f.dir, 'nurion.glb');
      writeFileSync(photo, pngBytes);
      writeFileSync(glb, fixtureGlb(header.id));
      const host = link.dev_server.hosts.find((value: string) => value.startsWith('['));
      assert.ok(host && isIPv6(host.slice(1, -1)) && isLoopbackHost(host.slice(1, -1)));
      const baseUrl = `http://${host}:${grant.relay.port}`;
      const { cards } = createCanvas();
      const modelCard = cards.find(card => card.kind === 'gen3d')!;
      const videoCard = cards.find(card => card.kind === 'video')!;
      const images: unknown[] = [];
      const placements: unknown[] = [];
      const panels: unknown[] = [];
      const external = 'fixture.model@1';
      const registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
        id: external, input: { type: 'object' }, output: { type: 'object' },
      });
      const capabilityProviders = registerGraphCapabilityProviderDeclaration(registry, {
        id: 'fixture-model', tier: 'free', provides: [external],
        invoke({ nodeId, input }) {
          if (nodeId === modelCard.id) images.push((input as { image_path?: string }).image_path);
          return { ok: true, outcome: 'ok', result: nodeId === modelCard.id ? { glb_path: glb } : {}, costUsd: 0 };
        },
      });
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
      const bearerToken = readLocalNexusToken(f.dir);
      assert.ok(bearerToken);
      const opts = { capabilityProviders, state, registry: new TabRegistry(state), eventBus: new NexusEventBus(), metaApi: { bearerToken, noAuth: false } };
      const fetchImpl = (url: string, init: RequestInit) => canvasAppBridge.run({
        home: f.dir, ownerExecutable: process.execPath,
        async launch(_, [, path]) {
          const { id, args } = await readStudioJson(path) as { id: string; args: Record<string, unknown> };
          if (id === 'booth.place') placements.push(args.asset);
          if (id === 'panel.generate') panels.push(args.panel);
          const reply = id === 'booth.place'
            ? { id: 'prop', wall: appPolicy.walls[0], size_m: [1, 1, 1], position_m: [0, 0, 0] }
            : { png_path: photo, panel_id: args.panel };
          await writeStudioJson(studioResultPath(path), reply);
        },
      }, async () => (await routeRequest(new Request(url, init), opts, {} as never, null, createDevProxyRuntimeRef()))!);

      const sideWalls = (appPolicy as typeof appPolicy & { side_walls: readonly string[] }).side_walls;
      assert.ok(Array.isArray(sideWalls) && sideWalls.length > 0);
      for (const side of sideWalls) {
        const model = createCanvas();
        model.panelKind = side;
        const saved = canvasToWeave(model, header);
        assert.ok('yaml' in saved);
        const graph = parse(saved.yaml);
        // Keep video local to the fixture as well, so the run needs no paid seat.
        for (const node of graph.nodes) if (node.id === modelCard.id || node.id === videoCard.id) node.requires = external;
        const path = join(f.dir, side + '.yaml');
        writeFileSync(path, stringify(graph));
        const opened = weaveToCanvas(readFileSync(path, 'utf8'));
        assert.ok(!('refused' in opened));
        assert.equal(opened.panelKind, side);
        input(opened, '', { path: photo });
        opened.panelText = header.id;
        const run = canvasRunWeave(opened, header);
        assert.ok('yaml' in run && run.skipImage);
        const states: string[] = [];
        const result = await runViaElanous({ ...run, locale: 'ko', onCard(id, card) {
          if (card.state !== 'running') states.push(id + '.' + card.state);
        } }, { locate: async () => baseUrl, fetchImpl });
        assert.deepEqual(result, { done: true });
        assert.deepEqual(states, ['gen3d.done', 'placement.done', 'panel.done', 'render.done', 'video.done']);
        ctx.recorder.event('desktop.check', { side, states, baseUrl });
      }
      assert.deepEqual(images, [photo, photo]);
      assert.deepEqual(placements, [glb, glb]);
      assert.deepEqual(panels, [...sideWalls]);

      const saved = canvasToWeave(createCanvas(), header);
      assert.ok('yaml' in saved);
      const alias = saved.yaml.replace('id: nurion', 'id: &name nurion').replace('purpose: fixture', 'purpose: *name');
      assert.equal(parse(alias).graph.purpose, header.id);
      const aliasUrl = `${baseUrl}${elanousPolicy.route}/${header.id}`;
      assert.equal(new URL(aliasUrl).hostname, host);
      const response = await fetchImpl(aliasUrl, {
        method: 'POST',
        headers: { authorization: `Bearer ${bearerToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          yaml: alias,
          input: { prompt: header.id, panel_text: header.id, panel_kind: appPolicy.panels[0] },
          locale: 'ko',
        }),
      });
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { error: 'weaveBad' });
      ctx.recorder.event('desktop.check', { aliasStatus: response.status, aliasUrl, panels });
      return { ok: true };
    } finally { f.close(); }
  },
}];
