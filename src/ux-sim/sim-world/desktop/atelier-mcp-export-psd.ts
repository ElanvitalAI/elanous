import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import atelierProductPolicy from '../../../../graphs/policies/atelier-product.yaml';
import { startAtelierApp } from '../../../../apps/desktop/src/atelier-app/app-shell.js';
import { boothScene, boothStudioPolicy, initialStudioState, studioReducer } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { defaultBrandKit, writeBrandKit } from '../../../../apps/desktop/src/booth-studio/brand-kit.js';
import { handlePropEvent, initialPropState, type PropBounds } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import type { Gen3dBridge } from '../../../../apps/desktop/src/booth-studio/gen3d-preload.js';
import { layoutGraphic } from '../../../../apps/desktop/src/booth-studio/panel-graphic.js';
import {
  createPanelPsdHandler, psdChannel,
} from '../../../../apps/desktop/src/booth-studio/panel-psd-main.js';
import type { registerStudioCommandApply } from '../../../../apps/desktop/src/booth-studio/studio-command-apply.js';
import { serveStudioStdio } from '../../../../apps/desktop/src/studio-mcp/entry.js';
import { photoCraftPolicy } from '../../../kit/atelier-image-edit/contract.js';
import { createEngineCache } from '../../../kit/atelier-image-edit/engine-cache.js';
import { createPhotoCraft, type PhotoCraftRun } from '../../../kit/atelier-image-edit/photocraft.js';
import { appPolicy, studioRequestDir } from '../../../kit/studio-mcp/app-bridge.js';
import { crc32 } from '../../../llm/bedrock-eventstream.js';
import type { SimWorldScenario } from '../types.js';

const desktopAppPath = resolve(import.meta.dir, '../../../../apps/desktop');
const nodeRequire = createRequire(import.meta.url);
let studioPreloadBundle: Promise<string> | undefined;
let studioRendererBundle: Promise<string> | undefined;

type RegisterBoothStudioCommands = <Model extends object>(
  windowBridge: {
    elanousBooth3d?: Gen3dBridge;
    panelPsd?: { request(request: unknown): Promise<unknown> };
  },
  deps: Omit<Parameters<typeof registerStudioCommandApply<Model>>[1], 'exportPanelPsd'>,
) => void;

function buildStudioPreloadCode(): Promise<string> {
  return (studioPreloadBundle ??= Bun.build({
    entrypoints: [join(desktopAppPath, 'src/atelier-app/studio-preload.ts')],
    target: 'node',
    format: 'cjs',
    external: ['electron'],
  }).then(async result => {
    assert.ok(result.success, 'studio-preload.ts bundle failed');
    return await result.outputs[0]!.text();
  }));
}

function buildBoothRendererCode(): Promise<string> {
  return (studioRendererBundle ??= Bun.build({
    entrypoints: [join(desktopAppPath, 'src/booth-studio/renderer.ts')],
    target: 'node',
    format: 'cjs',
    external: ['three', 'three/*'],
  }).then(async result => {
    assert.ok(result.success, 'booth-studio/renderer.ts bundle failed');
    return await result.outputs[0]!.text();
  }));
}

function loadRendererCommandRegistrar(rendererCode: string): RegisterBoothStudioCommands {
  const mod: { exports: { registerBoothStudioCommands?: RegisterBoothStudioCommands } } = { exports: {} };
  const stubRequire = (id: string) => {
    if (id === 'three' || id.startsWith('three/')) return {};
    return nodeRequire(id);
  };
  const runRenderer = new Function('require', 'module', 'exports', rendererCode) as (
    req: typeof stubRequire,
    moduleObj: typeof mod,
    exportsObj: typeof mod.exports,
  ) => void;
  runRenderer(stubRequire, mod, mod.exports);
  assert.equal(typeof mod.exports.registerBoothStudioCommands, 'function', 'booth-studio/renderer.ts did not export registerBoothStudioCommands');
  return mod.exports.registerBoothStudioCommands!;
}

interface PsdLayerInfo {
  name: string;
  kind: 'Type' | 'Pixel';
  text?: string;
  font?: string;
  weight?: number;
}

function pngFixture(width: number, height: number, seed: number): Uint8Array<ArrayBuffer> {
  const chunk = (kind: string, data: Buffer) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length);
    out.write(kind, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, out.length - 4)), out.length - 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  const pixel = Buffer.from([0, seed & 0xff, (seed * 3) & 0xff, (seed * 7) & 0xff]);
  return Uint8Array.from(Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixel)),
    chunk('IEND', Buffer.alloc(0)),
  ]));
}

function encodeUtf16Be(value: string): Buffer {
  const out = Buffer.alloc(value.length * 2);
  for (let i = 0; i < value.length; i++) out.writeUInt16BE(value.charCodeAt(i), i * 2);
  return out;
}

function decodeUtf16Be(buf: Buffer): string {
  let out = '';
  for (let i = 0; i + 1 < buf.length; i += 2) out += String.fromCharCode(buf.readUInt16BE(i));
  return out;
}

function writeMinimalPsd(width: number, height: number, layers: readonly PsdLayerInfo[]): Buffer {
  const header = Buffer.alloc(26);
  header.write('8BPS', 0, 'ascii');
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(3, 12);
  header.writeUInt32BE(height, 14);
  header.writeUInt32BE(width, 18);
  header.writeUInt16BE(8, 22);
  header.writeUInt16BE(3, 24);

  const records: Buffer[] = [];
  const channels: Buffer[] = [];
  for (const layer of layers) {
    const fixed = Buffer.alloc(16 + 2 + 18 + 12);
    fixed.writeInt32BE(height, 8);
    fixed.writeInt32BE(width, 12);
    fixed.writeUInt16BE(3, 16);
    for (let ch = 0; ch < 3; ch++) {
      fixed.writeInt16BE(ch, 18 + ch * 6);
      fixed.writeUInt32BE(2, 20 + ch * 6);
    }
    fixed.write('8BIMnorm', 36, 'ascii');
    fixed[44] = 255;

    const ascii = Buffer.from(layer.name.replace(/[^\x20-\x7e]/gu, '_').slice(0, 63), 'ascii');
    const pascalPad = (4 - ((1 + ascii.length) % 4)) % 4;
    const pascal = Buffer.concat([Buffer.from([ascii.length]), ascii, Buffer.alloc(pascalPad)]);

    const luniLen = Buffer.alloc(4);
    luniLen.writeUInt32BE(layer.name.length);
    const luniData = Buffer.concat([luniLen, encodeUtf16Be(layer.name)]);
    const luniPad = luniData.length % 2;
    const luniSize = Buffer.alloc(4);
    luniSize.writeUInt32BE(luniData.length + luniPad);
    const blocks = [Buffer.concat([Buffer.from('8BIMluni', 'ascii'), luniSize, luniData, Buffer.alloc(luniPad)])];

    if (layer.kind === 'Type' && layer.text !== undefined) {
      const textLen = Buffer.alloc(4);
      textLen.writeUInt32BE(layer.text.length);
      const meta = Buffer.from(JSON.stringify({ font: layer.font ?? '', weight: layer.weight }), 'utf8');
      const metaLen = Buffer.alloc(4);
      metaLen.writeUInt32BE(meta.length);
      const tyData = Buffer.concat([textLen, encodeUtf16Be(layer.text), metaLen, meta]);
      const tyPad = tyData.length % 2;
      const tySize = Buffer.alloc(4);
      tySize.writeUInt32BE(tyData.length + tyPad);
      blocks.push(Buffer.concat([Buffer.from('8BIMTySh', 'ascii'), tySize, tyData, Buffer.alloc(tyPad)]));
    }

    const extra = Buffer.concat([Buffer.alloc(4), Buffer.alloc(4), pascal, ...blocks]);
    const extraLen = Buffer.alloc(4);
    extraLen.writeUInt32BE(extra.length);
    records.push(Buffer.concat([fixed, extraLen, extra]));
    channels.push(Buffer.alloc(6));
  }

  const count = Buffer.alloc(2);
  count.writeInt16BE(layers.length, 0);
  const infoBody = Buffer.concat([count, ...records, ...channels]);
  const infoPad = infoBody.length % 2;
  const infoLen = Buffer.alloc(4);
  infoLen.writeUInt32BE(infoBody.length + infoPad);
  const maskBody = Buffer.concat([infoLen, infoBody, Buffer.alloc(infoPad), Buffer.alloc(4)]);
  const maskLen = Buffer.alloc(4);
  maskLen.writeUInt32BE(maskBody.length);
  return Buffer.concat([header, Buffer.alloc(4), Buffer.alloc(4), maskLen, maskBody, Buffer.alloc(2)]);
}

function parseMinimalPsd(bytes: Uint8Array): { signature: string; width: number; height: number; layers: PsdLayerInfo[] } {
  const buf = Buffer.from(bytes);
  const signature = buf.toString('ascii', 0, 4);
  const height = buf.readUInt32BE(14);
  const width = buf.readUInt32BE(18);
  let pos = 26;
  pos += 4 + buf.readUInt32BE(pos);
  pos += 4 + buf.readUInt32BE(pos);
  const sectionLen = buf.readUInt32BE(pos);
  pos += 4;
  const sectionEnd = pos + sectionLen;
  const infoLen = buf.readUInt32BE(pos);
  pos += 4;
  const infoEnd = pos + infoLen;
  const count = Math.abs(buf.readInt16BE(pos));
  pos += 2;
  const layers: PsdLayerInfo[] = [];
  for (let i = 0; i < count && pos < infoEnd && pos < sectionEnd; i++) {
    const chCount = buf.readUInt16BE(pos + 16);
    pos += 18 + chCount * 6 + 12;
    const extraLen = buf.readUInt32BE(pos);
    pos += 4;
    const extraEnd = pos + extraLen;
    pos += 4 + buf.readUInt32BE(pos);
    pos += 4 + buf.readUInt32BE(pos);
    const pascalLen = buf[pos]!;
    let name = buf.toString('ascii', pos + 1, pos + 1 + pascalLen);
    pos += Math.ceil((1 + pascalLen) / 4) * 4;
    let kind: 'Type' | 'Pixel' = 'Pixel';
    let text: string | undefined;
    let font: string | undefined;
    let weight: number | undefined;
    while (pos + 12 <= extraEnd) {
      const sig = buf.toString('ascii', pos, pos + 4);
      const key = buf.toString('ascii', pos + 4, pos + 8);
      const len = buf.readUInt32BE(pos + 8);
      pos += 12;
      if (sig === '8BIM' && key === 'luni') {
        const chars = buf.readUInt32BE(pos);
        name = decodeUtf16Be(buf.subarray(pos + 4, pos + 4 + chars * 2));
      } else if (sig === '8BIM' && key === 'TySh') {
        kind = 'Type';
        const chars = buf.readUInt32BE(pos);
        text = decodeUtf16Be(buf.subarray(pos + 4, pos + 4 + chars * 2));
        const metaPos = pos + 4 + chars * 2;
        const metaLen = buf.readUInt32BE(metaPos);
        const meta = JSON.parse(buf.toString('utf8', metaPos + 4, metaPos + 4 + metaLen)) as { font?: string; weight?: number };
        font = meta.font;
        weight = meta.weight;
      }
      pos += len;
    }
    pos = extraEnd;
    layers.push({ name, kind, ...(text !== undefined ? { text, font, weight } : {}) });
  }
  return { signature, width, height, layers };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-MCP-EXPORT-PSD',
  title: 'MCP lists export.psd, generates a brand panel without gen3d, and exports an editable 8BPS PSD into the work folder',
  async run(ctx) {
    const root = await mkdtemp(join(tmpdir(), 'studio-export-psd-sim-'));
    const workDir = join(root, 'work');
    const saveDir = join(root, 'save');
    const engineRoot = join(root, 'engine');
    const createdWindows: Array<{ close(): void }> = [];
    try {
      await mkdir(workDir, { recursive: true });
      await mkdir(saveDir, { recursive: true });
      const executable = join(root, 'atelier-launcher');
      await writeFile(executable, '', { mode: 0o700 });

      const fakeBinary = Buffer.from('PhotoCraft MCP simulation binary');
      const hash = createHash('sha256').update(fakeBinary).digest('hex');
      const offline = join(engineRoot, 'engines', 'photocraft', photoCraftPolicy.version, 'offline');
      const binary = join(offline, 'photocraft-cli');
      await mkdir(offline, { recursive: true });
      await writeFile(binary, fakeBinary);
      const cache = createEngineCache(engineRoot, {
        zip: 'fixture.zip', zip_sha256: hash, executable: 'photocraft-cli', executable_sha256: hash,
      });

      const title = `누리온 전시 안내 ${ctx.seed}`;
      const font = 'Noto Sans CJK KR';
      const kit = { ...defaultBrandKit(), titleFont: font };
      const brandKitPath = join(workDir, 'brand-kit.json');
      await writeFile(brandKitPath, writeBrandKit(kit));

      const runEngine: PhotoCraftRun = async (exe, args, cwd) => {
        assert.equal(exe, binary);
        if (args[0] === 'info') {
          const parsed = parseMinimalPsd(await readFile(join(cwd, args[2]!)));
          return JSON.stringify({
            width: parsed.width,
            height: parsed.height,
            layers: parsed.layers.map((layer, index) => ({
              id: index + 1,
              name: layer.name,
              kind: layer.kind,
              ...(layer.kind === 'Type' ? { text: { text: layer.text, font: layer.font, weight: layer.weight } } : {}),
            })),
          });
        }
        if (args.includes('type.fonts')) {
          return JSON.stringify({ command: 'type.fonts', result: { families: [font] } });
        }
        const commands = args.slice(3, -2);
        const steps: Array<{ id: string; params: Record<string, unknown> }> = [];
        for (let i = 0; i < commands.length; i += 4) {
          steps.push({ id: commands[i + 1]!, params: JSON.parse(commands[i + 3]!) });
        }
        const dims = steps.find(step => step.id === 'image.imageSize')!.params as { width: number; height: number };
        const bottomToTop: PsdLayerInfo[] = [];
        for (let i = 0; i < steps.length; i++) {
          const step = steps[i]!;
          if (step.id === 'layer.renameLayer' && i === 1) {
            bottomToTop.push({ name: String(step.params.name), kind: 'Pixel' });
          } else if (step.id === 'file.placeEmbedded') {
            const next = steps[i + 1];
            bottomToTop.push({ name: String(next?.params.name ?? 'layer'), kind: 'Pixel' });
          } else if (step.id === 'type.create') {
            bottomToTop.push({
              name: String(step.params.name),
              kind: 'Type',
              text: String(step.params.text),
              font: String(step.params.font),
              weight: typeof step.params.weight === 'number' ? step.params.weight : undefined,
            });
          }
        }
        await writeFile(join(cwd, args.at(-1)!), writeMinimalPsd(dims.width, dims.height, [...bottomToTop].reverse()));
        return steps.map(step => JSON.stringify({ command: step.id, result: {} })).join('\n');
      };

      const engine = createPhotoCraft({ executable: cache.executable, run: runEngine, platform: 'darwin' });
      const preloadCode = await buildStudioPreloadCode();
      const registerBoothStudioCommands = loadRendererCommandRegistrar(await buildBoothRendererCode());
      const userData = join(root, 'userdata');
      await mkdir(userData, { recursive: true });
      await writeFile(join(userData, atelierProductPolicy.code_entry.skip_marker), '');

      const app = Object.assign(new EventEmitter(), {
        requestSingleInstanceLock: () => true,
        whenReady: async () => {},
        quit() {},
        setName() {},
        setAboutPanelOptions() {},
        getAppPath: () => desktopAppPath,
        getLocale: () => 'ko',
        getPath: (name: string) => name === 'userData' ? userData : saveDir,
        isPackaged: false,
        getVersion: () => '0.0.0',
      });
      const ipcMain = Object.assign(new EventEmitter(), {
        handle() {},
      });

      const policy = boothStudioPolicy();
      let state = initialStudioState(policy);
      let props = initialPropState();
      const fontProbe = {
        available: (family: string) => family === font,
        supportsHangul: (family: string) => family === font,
      };
      const measure = (text: string, f: string) => Array.from(text).length * Number(f.match(/(\d+)px/u)?.[1] ?? 10);
      const context = {
        font: '', fillStyle: '', globalAlpha: 1, textAlign: 'center', textBaseline: 'middle',
        scale() {}, translate() {}, fillRect() {}, drawImage() {}, fillText() {}, strokeRect() {}, setLineDash() {},
        createLinearGradient: () => ({ addColorStop() {} }),
        measureText: () => ({ alphabeticBaseline: 0 }),
      };

      type WindowIpcHandler = (event: { sender: unknown; senderFrame: unknown }, ...args: unknown[]) => unknown;
      const exposed: Record<string, unknown> = {};
      let studioPreloadPassed: string | undefined;
      let psdIpcHits = 0;

      class StandaloneWindow extends EventEmitter {
        destroyed = false;
        minimized = false;
        readonly ipcHandlers = new Map<string, WindowIpcHandler>();
        readonly webContents: EventEmitter & {
          readonly mainFrame: { url: string };
          readonly session: EventEmitter;
          readonly ipc: { handle: (channel: string, listener: WindowIpcHandler) => void };
          setWindowOpenHandler: () => undefined;
          isLoadingMainFrame: () => boolean;
          send?: (channel: string, ...args: unknown[]) => void;
        };

        constructor(options?: { webPreferences?: { preload?: string } }) {
          super();
          studioPreloadPassed = options?.webPreferences?.preload;
          this.webContents = Object.assign(new EventEmitter(), {
            mainFrame: { url: '' },
            session: new EventEmitter(),
            ipc: { handle: (channel: string, listener: WindowIpcHandler) => { this.ipcHandlers.set(channel, listener); } },
            setWindowOpenHandler: () => undefined,
            isLoadingMainFrame: () => false,
          });
          createdWindows.push(this);
        }

        async loadFile(path: string) {
          readFileSync(path);
          this.webContents.mainFrame.url = pathToFileURL(path).href;
          this.webContents.send = (channel: string, ...args: unknown[]) => {
            this.webContents.emit(channel, ...args);
          };
          const fakeRequire = (id: string) => {
            assert.equal(id, 'electron');
            return {
              contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { exposed[name] = api; } },
              ipcRenderer: {
                on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
                  this.webContents.on(channel, (...args: unknown[]) => listener({}, ...args));
                },
                send: (channel: string, ...args: unknown[]) => {
                  ipcMain.emit(channel, { sender: this.webContents }, ...args);
                },
                invoke: async (channel: string, ...args: unknown[]) => {
                  if (channel === psdChannel) psdIpcHits++;
                  const handler = this.ipcHandlers.get(channel);
                  assert.ok(handler, `missing studio IPC handler for ${channel}`);
                  return await handler({ sender: this.webContents, senderFrame: this.webContents.mainFrame }, ...args);
                },
              },
            };
          };
          const runPreload = new Function('require', 'window', 'document', 'location', preloadCode) as (
            req: typeof fakeRequire,
            winObj: { addEventListener(): void },
            docObj: { getElementById(): null },
            locObj: { pathname: string },
          ) => void;
          runPreload(fakeRequire, { addEventListener() {} }, { getElementById: () => null }, { pathname: '/booth-studio/booth-studio.html' });

          assert.ok(exposed.panelPsd, 'studio-preload did not expose window.panelPsd');
          assert.ok(exposed.elanousGrant, 'studio-preload dropped window.elanousGrant');
          // Route through the product booth-studio renderer registration function (no duplicate exportPanelPsd wiring in the scene).
          registerBoothStudioCommands(exposed as { elanousBooth3d?: Gen3dBridge; panelPsd?: { request(req: unknown): Promise<unknown> } }, {
            policy,
            state: () => state,
            props: () => props,
            dispatch: action => { state = studioReducer(state, action, policy); },
            propAction: action => {
              const result = handlePropEvent({ type: 'booth.prop.requested', action }, props, state.dims);
              props = result.state;
              return result;
            },
            parseProp: async (): Promise<{ bounds: PropBounds; faces: number }> => { throw new Error('Unexpected prop parse'); },
            measureProp: model => model,
            attachProp() {},
            disposeProp() {},
            addPictures: async files => {
              const id = `panel-${files[0]?.name ?? 'graphic.png'}`;
              state = studioReducer(state, { type: 'add-asset', asset: { id, name: files[0]!.name, widthPx: 100, heightPx: 100 } }, policy);
              return [id];
            },
            brand: () => ({ kit: defaultBrandKit(), logo: null, fontProbe }),
            measure,
            canvas: () => ({ width: 0, height: 0, getContext: () => context }) as unknown as HTMLCanvasElement,
            canvasBlob: async ({ width, height }) => new Blob([pngFixture(width, height, ctx.seed)], { type: 'image/png' }),
            say() {},
          });
          this.webContents.emit('did-finish-load');
        }

        isDestroyed() { return this.destroyed; }
        isMinimized() { return this.minimized; }
        restore() { this.minimized = false; }
        focus() {}
        close() {
          if (this.destroyed) return;
          this.destroyed = true;
          this.emit('closed');
        }
      }

      await startAtelierApp({
        app,
        BrowserWindow: StandaloneWindow,
        dialog: { showMessageBox: async () => undefined },
        ipcMain,
        Menu: { buildFromTemplate: (items: unknown) => items, setApplicationMenu() {} },
        shell: { showItemInFolder() {} },
      } as unknown as Parameters<typeof startAtelierApp>[0], {
        platform: 'win32',
        args: [],
        isolatedUserData: root,
        studioHome: root,
        psdHandler: ({ savePath, reveal, log }) => createPanelPsdHandler({ cache, engine, savePath, reveal, log }),
      });
      assert.equal(studioPreloadPassed, join(desktopAppPath, 'dist/atelier-studio-preload.cjs'));

      const launch = async (_path: string, argv: string[]) => {
        app.emit('second-instance', {}, argv);
      };

      async function call(method: string, params?: Record<string, unknown>) {
        const chunks: string[] = [];
        const request = { jsonrpc: '2.0', id: ctx.seed, method, params };
        await serveStudioStdio(Readable.from([JSON.stringify(request) + '\n']), new Writable({
          write(chunk, _encoding, done) { chunks.push(chunk.toString()); done(); },
        }), {
          cwd: workDir,
          locale: 'ko',
          runner: { run: async () => { throw new Error('Unexpected gen3d call'); } },
          appBridge: { home: root, platform: 'linux', ownerExecutable: executable, launch },
        });
        const response = JSON.parse(chunks.join(''));
        assert.ok(response.result, chunks.join(''));
        return response.result;
      }

      // 1. tools/list exposes export.psd from studio-mcp.yaml.
      const listed = await call('tools/list');
      const names = listed.tools.map((tool: { name: string }) => tool.name);
      assert.ok(names.includes(appPolicy.psd.command), `tools/list missing ${appPolicy.psd.command}`);

      // 2. Calling export.psd before placing a panel is refused with panel-not-placed.
      const beforePlace = (await call('tools/call', { name: appPolicy.psd.command, arguments: {} })).structuredContent;
      assert.equal(beforePlace.code, 'panel-not-placed');

      // 3. Place brand panel via panel.generate (gen3d-free) on counter panel, then export.psd.
      const panelId = 'counter';
      const generated = (await call('tools/call', {
        name: 'panel.generate',
        arguments: { panel: panelId, text: title, brand_kit: brandKitPath },
      })).structuredContent;
      assert.equal(generated.panel_id, panelId);

      const exported = (await call('tools/call', {
        name: appPolicy.psd.command,
        arguments: { panel: panelId, name: 'nurion-panel.psd' },
      })).structuredContent;
      assert.equal(typeof exported.psd_path, 'string');
      assert.equal(dirname(exported.psd_path), workDir);

      // 4. Parse the written PSD binary: 8BPS header, sheet dimensions, snapshot layer count, Type layer text.
      const counter = boothScene(state.dims, policy).panels.find(item => item.id === panelId)!;
      const expectedPlan = layoutGraphic(counter, kit, { title, subtitle: '', body: '' }, measure, fontProbe);
      const parsed = parseMinimalPsd(await readFile(exported.psd_path));
      assert.equal(parsed.signature, '8BPS');
      assert.deepEqual([parsed.width, parsed.height], [...expectedPlan.print.sheetPx]);
      assert.equal(parsed.layers.length, expectedPlan.layers.length + 1);
      assert.equal(parsed.layers[0]?.kind, 'Type');
      assert.equal(parsed.layers[0]?.text, title);

      // 5. Second export with the same name lands as -1.psd without overwriting the first.
      const collision = (await call('tools/call', {
        name: appPolicy.psd.command,
        arguments: { panel: panelId, name: 'nurion-panel.psd' },
      })).structuredContent;
      assert.equal(collision.psd_path, join(workDir, 'nurion-panel-1.psd'));

      // 6. Unsafe path and Windows-forbidden names are refused before reaching the app and write nothing.
      const psdHitsBeforeRefusal = psdIpcHits;
      const refused = (await call('tools/call', {
        name: appPolicy.psd.command,
        arguments: { panel: panelId, name: '../outside.psd' },
      })).structuredContent;
      assert.equal(refused.code, 'bad-arguments');
      const refusedWinName = (await call('tools/call', {
        name: appPolicy.psd.command,
        arguments: { panel: panelId, name: 'panel?.psd' },
      })).structuredContent;
      assert.equal(refusedWinName.code, 'bad-arguments');
      assert.equal(psdIpcHits, psdHitsBeforeRefusal);
      assert.deepEqual(await readdir(studioRequestDir(root)), []);

      assert.ok(psdIpcHits >= 2, `expected standalone Atelier PSD IPC hits >= 2, got ${psdIpcHits}`);
      ctx.recorder.event('desktop.check', {
        command: appPolicy.psd.command,
        panel: panelId,
        signature: parsed.signature,
        layers: parsed.layers.length,
        text: parsed.layers[0]?.text,
        collision: 'nurion-panel-1.psd',
        refusedUnsafeName: refused.code,
        refusedWindowsName: refusedWinName.code,
        standaloneShellPsdIpcHits: psdIpcHits,
      });
      return { ok: true };
    } finally {
      for (const win of createdWindows) win.close();
      await rm(root, { recursive: true, force: true });
    }
  },
}];
