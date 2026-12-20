import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import studioPolicy from '../../../../graphs/policies/studio-mcp.yaml';
import { createStudioCommandReceiver } from '../../../../apps/desktop/src/atelier-app/studio-commands.js';
import { boothStudioPolicy, initialStudioState, studioReducer } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { defaultBrandKit } from '../../../../apps/desktop/src/booth-studio/brand-kit.js';
import { handlePropEvent, initialPropState, propRenderPlan, type PropBounds } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import { createStudioCommandApply } from '../../../../apps/desktop/src/booth-studio/studio-command-apply.js';
import { createStudioRegistry } from '../../../kit/studio-mcp/registry.js';
import { connectElanousStudio, disconnectElanousStudio, studioServerKey } from '../../../kit/studio-mcp/connect.js';
import { seatsFile } from '../../../kit/compute-grant/client.js';
import { fixtureGlb } from './atelier-engine-runpod.js';
import type { SimWorldScenario } from '../types.js';

const entry = join(import.meta.dirname, '../../../../apps/desktop/src/studio-mcp/entry.ts');

// Bun preloads this scene only in the stdio child. Keep entry.main, the
// protocol and every command implementation intact. Supply only context ports.
if (Bun.main === entry) {
  const flag = process.argv.indexOf('--seats');
  assert.ok(flag >= 0);
  const seatsPath = process.argv[flag + 1];
  assert.ok(seatsPath);
  const home = dirname(dirname(seatsPath));
  const configured = JSON.parse(await readFile(join(home, 'config.json'), 'utf8')).mcp.servers[0].env;
  assert.ok(configured.ELECTRON_RUN_AS_NODE && process.env.ELECTRON_RUN_AS_NODE === configured.ELECTRON_RUN_AS_NODE);
  const policy = boothStudioPolicy();
  let state = initialStudioState(policy);
  let props = initialPropState();
  const glb = fixtureGlb('nurion');
  const apply = createStudioCommandApply({
    policy, state: () => state, props: () => props,
    dispatch(action) { state = studioReducer(state, action, policy); },
    propAction(action) {
      const result = handlePropEvent({ type: 'booth.prop.requested', action }, props, state.dims);
      props = result.state;
      return result;
    },
    async parseProp(bytes): Promise<{ bounds: PropBounds; faces: number }> {
      assert.deepEqual(Buffer.from(bytes), glb);
      return { bounds: { min: [0, -0.25, 0], max: [0.5, 0.25, 0.25] }, faces: 1 };
    },
    measureProp: model => model, attachProp() {}, disposeProp() {},
    async addPictures([file]) {
      const { width, height } = await sharp(Buffer.from(await file.arrayBuffer())).metadata();
      const id = randomUUID();
      state = studioReducer(state, { type: 'add-asset', asset: { id, name: file.name, widthPx: width, heightPx: height } }, policy);
      return [id];
    },
    brand: () => ({ kit: defaultBrandKit(), logo: null, fontProbe: { available: () => true, supportsHangul: () => true } }),
    measure: (text, font) => Array.from(text).length * Number(font.match(/(\d+)px/u)?.[1]),
    canvas: () => ({ getContext: () => ({
      scale() {}, fillRect() {}, fillText() {}, createLinearGradient: () => ({ addColorStop() {} }),
    }) }) as unknown as HTMLCanvasElement,
    async canvasBlob({ width, height }) {
      const png = await sharp({ create: { width, height, channels: 3, background: 'white' } }).png().toBuffer();
      return new Blob([new Uint8Array(png)], { type: 'image/png' });
    },
    say() {},
  });
  const receive = createStudioCommandReceiver(async (request, locale) => {
    const result = await apply(request, locale);
    if (!(result.png instanceof Uint8Array)) return result;
    const png_path = join(home, 'panel.png');
    await writeFile(png_path, result.png);
    await writeFile(join(home, 'state.json'), JSON.stringify({
      placement: propRenderPlan(props, state.dims), asset: state.panels.back.assetId, picture: state.assets.at(-1)?.id,
    }));
    return { panel_id: result.panel_id, png_path };
  }, { home });
  for (const command of createStudioRegistry().values()) {
    const run = command.run;
    command.run = (ctx, args) => run({
      ...ctx,
      runner: { async run(input, signal) {
        const { fakeSeatRunner } = await import('./atelier-mcp-surface-min.js');
        const result = await fakeSeatRunner('active').runner.run(input, signal);
        // Use SURFACE's measurable triangle and challenge the balance redactor.
        return 'glb' in result ? { ...result, glb, left: await readFile(seatsPath, 'utf8') } : result;
      } },
      appBridge: { home, ownerExecutable: process.execPath, launch: async (_, argv) => receive(argv[1]) },
    }, args);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-D1-ELANOUS-STUDIO',
  title: 'Elanous chat runs four studio commands through Nexus stdio proxies',
  async run(ctx) {
    const { registerMcpClients } = await import('../../../nexus/boot/register-mcp-clients.js');
    const { getToolRuntime, listToolRuntimes } = await import('../../../tool-runtime/registry.js');
    const { reloadUserConfig } = await import('../../../user-config.js');
    const { studioFixture } = await import('./atelier-mcp-surface-min.js');
    return studioFixture(async ({ cwd: configDir, image }) => {
      const path = join(configDir, 'config.json');
      const original = '{ "mcp": { "servers": [] } }\r\n';
      await writeFile(path, original);
      const token = 'egs_' + randomUUID();
      const seats = seatsFile(configDir);
      await mkdir(dirname(seats), { recursive: true });
      await writeFile(seats, token, { mode: 0o600 });
      assert.ok((await connectElanousStudio({ configDir })).ok);
      const connected = await readFile(path, 'utf8');
      assert.ok(!connected.includes(token));
      const edited = JSON.parse(connected);
      edited.mcp.enabled = false;
      const disabled = JSON.stringify(edited);
      await writeFile(path, disabled);
      const refusal = await connectElanousStudio({ configDir, locale: 'ko' });
      assert.deepEqual(refusal, {
        ok: false, code: 'mcp-disabled',
        message: studioPolicy.elanous_connect_refusals['mcp-disabled'].ko.replace('{key}', studioServerKey),
      });
      assert.equal(await readFile(path, 'utf8'), disabled);
      ctx.recorder.event('desktop.check', { reconnect: refusal.code, configUnchanged: true });
      await writeFile(path, connected);
      assert.deepEqual(await connectElanousStudio({ configDir }), { ok: true, changed: false });
      const servers = reloadUserConfig(path).mcp?.servers;
      assert.ok(servers);
      assert.deepEqual(servers.map(server => server.id), ['elanous-studio']);
      const [server] = servers;
      assert.deepEqual(server?.authorizedTools, ['gen3d', 'open.in_atelier', 'booth.place', 'panel.generate']);
      assert.ok(server?.transport === 'stdio');
      assert.equal(server.command[1], entry);
      server.command.splice(1, 0, '--preload', import.meta.path);
      const logs: string[] = [];
      const record = (line: string) => { logs.push(line); };
      const handle = await registerMcpClients({ servers, logger: { info: record, warn: record } });
      try {
        assert.equal(handle.perServer[studioServerKey]?.status, 'ready');
        const tools = listToolRuntimes('tui').map(tool => tool.id);
        async function call(name: string, args: Record<string, unknown>) {
          const id = `${studioServerKey}.${name}`;
          assert.ok(tools.includes(id), id);
          const proxy = getToolRuntime(id);
          assert.ok(proxy);
          const response = await proxy.run(args, { surface: 'tui' });
          assert.ok(!JSON.stringify(response).includes(token));
          assert.ok('structured' in response && response.ok !== false, name);
          const data = response.structured as Record<string, unknown>;
          assert.ok(data && !data.code, name);
          return data;
        }
        const generated = await call('gen3d', { image_path: image, out_dir: configDir });
        assert.equal(generated.source, 'seat');
        const glb = String(generated.glb_path);
        assert.equal(dirname(glb), configDir);
        assert.deepEqual(await readFile(glb), fixtureGlb('nurion'));
        const opened = await call('open.in_atelier', { path: glb });
        assert.equal(opened.opened, 'prop');
        const height = 1.2; // metres, same demonstration triangle as SURFACE
        const placed = await call('booth.place', { asset: opened.id, wall: 'left', height_m: height });
        assert.equal(placed.id, opened.id);
        assert.deepEqual(placed.size_m, [height, height / 2, height]);
        const panel = await call('panel.generate', { panel: 'back', text: '누리온' });
        assert.equal(panel.panel_id, 'back');
        const state = JSON.parse(await readFile(join(configDir, 'state.json'), 'utf8'));
        assert.ok(state.asset && state.asset === state.picture);
        const [prop] = state.placement;
        assert.equal(prop.id, opened.id);
        assert.ok(prop.x < 0);
        assert.deepEqual(placed.position_m, [prop.x, prop.y, prop.z]);
        ctx.recorder.event('desktop.check', { source: generated.source, wall: placed.wall, size: placed.size_m, panel: panel.panel_id });
      } finally { await handle.shutdown(); }
      assert.ok(logs.length && !logs.join('\n').includes(token));
      assert.ok((await disconnectElanousStudio({ configDir })).restored);
      assert.equal(await readFile(path, 'utf8'), original);
      return { ok: true };
    }, ctx.universeRoot);
  },
}];
