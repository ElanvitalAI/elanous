import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { fixtureGlb } from './atelier-engine-runpod.js';
import { boothScene, boothStudioPolicy, initialStudioState, studioReducer } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { defaultBrandKit, graphicPolicy, writeBrandKit } from '../../../../apps/desktop/src/booth-studio/brand-kit.js';
import { layoutGraphic, printPngDensity } from '../../../../apps/desktop/src/booth-studio/panel-graphic.js';
import { handlePropEvent, initialPropState, propRenderPlan, type PropBounds } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import { registerStudioCommandApply } from '../../../../apps/desktop/src/booth-studio/studio-command-apply.js';
import type { Gen3dBridge } from '../../../../apps/desktop/src/booth-studio/gen3d-preload.js';
import { Readable, Writable } from 'node:stream';
import { startAtelierShell } from '../../../../apps/desktop/src/atelier-app/app-shell.js';
import { createStudioCommandReceiver, createStudioWindowHandler } from '../../../../apps/desktop/src/atelier-app/studio-commands.js';
import { serveStudioStdio } from '../../../../apps/desktop/src/studio-mcp/entry.js';
import { appPolicy, commandFlag, studioRequestDir, studioResultPath, writeStudioJson } from '../../../kit/studio-mcp/app-bridge.js';
import studioMcpPolicy from '../../../../graphs/policies/studio-mcp.yaml';
import type { SimWorldScenario } from '../types.js';

// Chromium's canvas PNG density for apply mode. Print export uses the brand print policy.
const canvasDpi = 96;
// The server lists every command the policy declares (one source · new commands do not break this scene).
const toolNames: readonly string[] = studioMcpPolicy.commands;
// D2 demo chain (ATELIER-MCP-SURFACE done criterion): gen3d → open.in_atelier → booth.place → panel.generate.
const demoTools = ['gen3d', 'open.in_atelier', 'booth.place', 'panel.generate'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-MCP-SURFACE',
  title: 'Studio MCP opens a prop, places it at real size and applies a branded panel',
  async run(ctx) {
    const home = await mkdtemp(join(tmpdir(), 'studio-core-'));
    try {
      const executable = join(home, 'launcher');
      const propFile = join(home, 'nurion.glb');
      await writeFile(executable, '', { mode: 0o700 });
      const glb = fixtureGlb('nurion');
      await writeFile(propFile, glb);
      const app = Object.assign(new EventEmitter(), {
        requestSingleInstanceLock: () => true, whenReady: async () => {},
        quit() {}, setName() {}, setAboutPanelOptions() {},
      });
      const ipc = new EventEmitter();
      const contents = { send: (channel: string, ...args: unknown[]) => { ipc.emit(channel, ...args); } };
      const bridge: Pick<Gen3dBridge, 'onStudioCommand' | 'replyStudioCommand'> = {
        onStudioCommand: callback => { ipc.on('elanous:studio-command:run', callback); },
        replyStudioCommand: (id, result) => { ipc.emit('elanous:studio-command:reply', { sender: contents }, id, result); },
      };
      const policy = boothStudioPolicy();
      let state = initialStudioState(policy);
      let props = initialPropState();
      const models = new Set<string>();
      const notices: string[] = [];
      const title = '누리온 전시 안내';
      const kit = { ...defaultBrandKit(), titleFont: 'Noto Sans CJK KR' };
      const brandKit = join(home, 'brand-kit.json');
      await writeFile(brandKit, writeBrandKit(kit));
      const fontProbe = {
        available: (family: string) => family === kit.titleFont,
        supportsHangul: (family: string) => family === kit.titleFont,
      };
      const measure = (text: string, font: string) => Array.from(text).length * Number(font.match(/(\d+)px/u)?.[1]);
      const painted: Array<{ text: string; x: number; y: number; font: string }> = [];
      const context = {
        font: '',
        scale() {}, fillRect() {},
        createLinearGradient: () => ({ addColorStop() {} }),
        fillText(text: string, x: number, y: number) { painted.push({ text, x, y, font: this.font }); },
      };
      registerStudioCommandApply(bridge, {
        policy, state: () => state, props: () => props,
        dispatch: action => { state = studioReducer(state, action, policy); },
        propAction: action => {
          const result = handlePropEvent({ type: 'booth.prop.requested', action }, props, state.dims);
          props = result.state;
          return result;
        },
        parseProp: async (bytes): Promise<{ bounds: PropBounds; faces: number }> => {
          assert.deepEqual(Buffer.from(bytes), glb);
          // Measurements of the triangle in fixtureGlb.
          return { bounds: { min: [0, -0.25, 0], max: [0.5, 0.25, 0.25] }, faces: 1 };
        },
        measureProp: model => model,
        attachProp: id => { models.add(id); },
        disposeProp() {},
        async addPictures(files) {
          const file = files[0];
          const { width, height, format } = await sharp(Buffer.from(await file.arrayBuffer())).metadata();
          assert.equal(format, 'png');
          const id = 'panel-picture';
          state = studioReducer(state, { type: 'add-asset', asset: { id, name: file.name, widthPx: width, heightPx: height } }, policy);
          return [id];
        },
        brand: () => ({ kit: defaultBrandKit(), logo: null, fontProbe }),
        measure,
        say: (_level, key) => { notices.push(key); },
        canvas: () => ({ width: 0, height: 0, getContext: () => context }) as unknown as HTMLCanvasElement,
        async canvasBlob({ width, height }) {
          // Fixture pixels are independent of the drawing calls recorded above.
          const png = await sharp({ create: { width, height, channels: 3, background: 'white' } }).png().toBuffer();
          return new Blob([printPngDensity(png, canvasDpi)], { type: 'image/png' });
        },
      });
      const receive = createStudioCommandReceiver(createStudioWindowHandler({
        ipc, contents: async () => contents, saveDir: join(home, 'panels'),
      }), { home });
      let delivered: Promise<void> | undefined;
      await startAtelierShell({
        app, platform: 'win32', locale: () => 'ko', argv: [],
        studio: () => ({ open() {}, studioCommand: path => (delivered = receive(path)) }),
        setMenu() {}, showAbout() {}, showNotices() {},
      });
      const dir = studioRequestDir(home);
      let exchanges = 0;
      const launch = async (_path: string, argv: string[]) => {
        app.emit('second-instance', {}, argv);
        await delivered;
        assert.ok((await readFile(studioResultPath(argv[1]))).length);
        exchanges++;
      };
      async function call(method: string, params?: Record<string, unknown>) {
        const chunks: string[] = [];
        const input = { jsonrpc: '2.0', id: ctx.seed, method, params };
        await serveStudioStdio(Readable.from([JSON.stringify(input) + '\n']), new Writable({
          write(chunk, _encoding, done) { chunks.push(chunk.toString()); done(); },
        }), {
          cwd: home, locale: 'ko',
          runner: { run: async () => { throw new Error('Unexpected 3D generation'); } },
          appBridge: { home, platform: 'linux', ownerExecutable: executable, launch },
        });
        const response = JSON.parse(chunks.join(''));
        assert.ok(response.result, chunks.join(''));
        return response.result;
      }

      const listed = await call('tools/list');
      assert.deepEqual(listed.tools.map((tool: { name: string }) => tool.name), toolNames);
      // The demo chain must survive even if the policy and the server lose a command together.
      for (const name of demoTools) assert.ok(toolNames.includes(name), `policy commands lost demo tool ${name}`);
      const opened = (await call('tools/call', { name: 'open.in_atelier', arguments: { path: propFile } })).structuredContent;
      assert.equal(opened.opened, 'prop');
      assert.ok(models.has(opened.id));
      const height = 1.2; // D2 demonstration height in metres.
      const placed = (await call('tools/call', { name: 'booth.place', arguments: { asset: opened.id, wall: 'left', height_m: height } })).structuredContent;
      assert.equal(placed.id, opened.id);
      assert.equal(placed.wall, 'left');
      assert.deepEqual(placed.size_m, [height, height / 2, height]);
      const [position] = propRenderPlan(props, state.dims);
      assert.equal(position.x, -(state.dims.widthM - height) / 2);
      assert.deepEqual(placed.position_m, [position.x, position.y, position.z]);
      const back = boothScene(state.dims, policy).panels.find(item => item.id === 'back');
      assert.ok(back);
      const plan = layoutGraphic(back.size, kit, { title, subtitle: '', body: '' }, measure, fontProbe);
      const [layer] = plan.layers;
      assert.equal(plan.layers.length, 1);
      assert.equal(layer.role, 'title');
      assert.deepEqual(layer.layout.lines.map(line => line.text), [title]);
      assert.ok(layer.layout.font.includes(`'${kit.titleFont}'`), 'Hangul title must use the brand kit font');
      assert.ok(!plan.notices.includes('overflow'));
      const { print, width, height: previewHeight, safe } = plan;
      assert.deepEqual(print.trimMm, back.size.map(metres => Math.round(metres * 1000)));
      assert.deepEqual(print.sheetMm, print.trimMm.map(mm => mm + 2 * graphicPolicy.print.bleedMm));
      assert.equal(print.dpi, graphicPolicy.print.dpi);
      const inset = Math.min(width, previewHeight) * graphicPolicy.safeRatio;
      assert.deepEqual(safe, { x: inset, y: inset, width: width - 2 * inset, height: previewHeight - 2 * inset });
      assert.deepEqual(layer.rect, safe);

      const panel = (await call('tools/call', {
        name: 'panel.generate', arguments: { panel: 'back', text: title, brand_kit: brandKit },
      })).structuredContent;
      assert.equal(panel.panel_id, 'back');
      assert.deepEqual(panel.notes, ['gradient']);
      assert.deepEqual(notices, ['brand.source.gradient']);
      assert.deepEqual(painted.map(line => line.text), [title], 'MCP must paint the requested title');
      assert.deepEqual(painted.map(line => line.font), [layer.layout.font], 'MCP must paint with the brand kit font');
      assert.deepEqual(painted.map(({ x, y }) => [x, y]), layer.layout.lines.map(line => [
        layer.rect.x + line.x, layer.rect.y + line.y,
      ]));
      assert.equal(state.panels.back.assetId, 'panel-picture');
      const png = await readFile(panel.png_path);
      const metadata = await sharp(png).metadata();
      assert.deepEqual([metadata.format, metadata.width, metadata.height, metadata.density],
        ['png', width, previewHeight, canvasDpi]);
      assert.equal(exchanges, 3);
      assert.deepEqual(await readdir(dir), []);
      ctx.recorder.event('desktop.check', {
        tools: toolNames, opened: opened.opened, wall: placed.wall, size_m: placed.size_m,
        position_m: placed.position_m, panel: panel.panel_id, background: panel.notes, exchanges,
      });
      return { ok: true };
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
}, {
  id: 'ATELIER-MCP-SURFACE-EDGES',
  title: 'Studio MCP refusals and file cleanup',
  async run(ctx) {
    const home = await mkdtemp(join(tmpdir(), 'studio-edges-'));
    try {
      const executable = join(home, 'launcher');
      const unsupported = join(home, 'unsupported.obj');
      await writeFile(executable, '', { mode: 0o700 });
      await writeFile(unsupported, 'fixture');
      const seat = `egs_sim_${ctx.seed}`;
      const logs: unknown[] = [];
      const wire: string[] = [];
      let writes = 0;
      const receive = createStudioCommandReceiver(async () => { writes++; return {}; }, {
        home, observe: entry => logs.push(entry),
      });
      const app = Object.assign(new EventEmitter(), {
        requestSingleInstanceLock: () => true,
        whenReady: async () => {},
        quit: () => {},
        setName: () => {},
        setAboutPanelOptions: () => {},
      });
      let delivered: Promise<void> | undefined;
      await startAtelierShell({
        app, platform: 'win32', locale: () => 'en', argv: [],
        studio: () => ({
          open: () => {},
          studioCommand: path => (delivered = receive(path)),
        }),
        setMenu: () => {}, showAbout: () => {}, showNotices: () => {},
      });
      const dir = studioRequestDir(home);
      const launch = async (_path: string, argv: string[]) => {
        wire.push(await readFile(argv[1], 'utf8'));
        app.emit('second-instance', {}, argv);
        await delivered;
        wire.push(await readFile(studioResultPath(argv[1]), 'utf8'));
      };
      async function call(path: string, mode: 'missing' | 'running' | 'silent' | 'credit') {
        const chunks: string[] = [];
        const input = { jsonrpc: '2.0', id: ctx.seed, method: 'tools/call', params: {
          name: mode === 'credit' ? 'gen3d' : 'open.in_atelier',
          arguments: mode === 'credit' ? { prompt: 'fixture' } : { path },
        } };
        await serveStudioStdio(Readable.from([JSON.stringify(input) + '\n']), new Writable({
          write(chunk, _encoding, done) { chunks.push(chunk.toString()); done(); },
        }), {
          cwd: home,
          runner: { run: async () => ({ refused: 'seat-ended', detail: seat }) },
          appBridge: {
            home, platform: 'linux', ownerExecutable: mode === 'missing' ? undefined : executable,
            launch: mode === 'silent' ? async () => {} : launch,
            timeoutMs: mode === 'silent' ? appPolicy.poll_ms : undefined,
          },
        });
        const stdout = chunks.join('');
        wire.push(stdout);
        return JSON.parse(stdout).result.structuredContent.code;
      }
      const missing = join(home, 'missing.glb');
      assert.equal(await call(missing, 'missing'), 'atelier-not-installed');
      assert.equal(await call(missing, 'running'), 'bad-path');
      assert.equal(await call(unsupported, 'running'), 'bad-path');
      assert.equal(await call(missing, 'silent'), 'app-timeout');
      assert.equal(await call(missing, 'credit'), 'seat-ended');
      assert.deepEqual(await readdir(dir), []);
      const path = join(dir, `${randomUUID()}.json`);
      await writeStudioJson(path, { id: 'not-registered', locale: 'en', args: {} });
      await launch(executable, [commandFlag, path]);
      assert.equal(JSON.parse(await readFile(studioResultPath(path), 'utf8')).code, 'unknown-command');
      assert.equal(writes, 0);
      assert.equal(JSON.stringify([wire, logs]).includes(seat), false);
      ctx.recorder.event('desktop.check', { refusals: true, stateWrites: writes, credentialOccurrences: 0 });
      return { ok: true };
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
}];
