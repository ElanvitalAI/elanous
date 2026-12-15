import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import { openBrandPanel } from '../../../../apps/desktop/src/booth-studio/brand-panel-view.js';
import { defaultBrandKit } from '../../../../apps/desktop/src/booth-studio/brand-kit.js';
import { createPanelPsdHandler } from '../../../../apps/desktop/src/booth-studio/panel-psd-main.js';
import { psdOffer, type PanelPsdRequest, type PanelPsdSnapshot } from '../../../../apps/desktop/src/booth-studio/panel-psd.js';
import { deliverPanelGraphic, layoutGraphic } from '../../../../apps/desktop/src/booth-studio/panel-graphic.js';
import { crc32 } from '../../../llm/bedrock-eventstream.js';
import { photoCraftPolicy } from '../../../kit/atelier-image-edit/contract.js';
import { createEngineCache } from '../../../kit/atelier-image-edit/engine-cache.js';
import { createPhotoCraft, type PhotoCraftRun } from '../../../kit/atelier-image-edit/photocraft.js';
import type { SimWorldScenario } from '../types.js';

const sizeM = [0.254, 0.254] as const;
const font = 'Nanum Gothic';
const original = '누리온 전시 안내';
const edit = ' 확인';
const screen = layoutGraphic(sizeM, { ...defaultBrandKit(), titleFont: font, logoPath: 'logo.png' }, { title: original, subtitle: '', body: '' }, text => text.length * 10, {
  available: () => true, supportsHangul: () => true,
});
const [width, height] = screen.print.sheetPx;
const center = [width / 2, height / 2];
const screenTitle = screen.layers.find(layer => layer.role === 'title');
const screenTitleWeight = screenTitle?.layout.weight ?? '';
const expectedTitleWeight = screenTitleWeight === 'bold' ? 700 : screenTitleWeight === 'normal' ? 400 : Number(screenTitleWeight);

// Projected from the spike's panel.psd.info.json and panel.psd.run.jsonl.
const measuredLayers = [
  { name: '한글 문구', kind: 'Type', id: 4, bounds: [91, 113, 507, 69], text: { text: original, font, sizePt: 72 } },
  { name: '로고', kind: 'Pixel', id: 3, bounds: [820, 64, 120, 120] },
  { name: '배경 그림', kind: 'Pixel', id: 2, bounds: [0, 0, width, height] },
];
const measuredRun = [
  { command: 'image.imageSize', result: { height, width } },
  { command: 'layer.renameLayer', result: null },
  { command: 'file.placeEmbedded', result: { bounds: [816, 60, 944, 188], boundsLTRB: [816, 60, 944, 188], frame: null, layer: 6, scale: 100, smartObject: false, warnings: [] } },
  { command: 'layer.renameLayer', result: null },
  { command: 'type.create', result: { bounds: [91, 113, 598, 182], boundsLTRB: [91, 113, 598, 182], layer: 7 } },
];

function png(w: number, h: number, seed: number): ArrayBuffer {
  const chunk = (kind: string, data: Buffer) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length);
    out.write(kind, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, out.length - 4)), out.length - 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w);
  header.writeUInt32BE(h, 4);
  header.set([8, 2], 8); // 8-bit RGB
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) rows.fill(seed, y * (w * 3 + 1) + 1, (y + 1) * (w * 3 + 1));
  return Uint8Array.from(Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ])).buffer;
}

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

type Check = (label: string, actual: unknown, expected: unknown) => void;

async function withPanel(seed: number, check: Check, use: (panel: Awaited<ReturnType<typeof openPanel>>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'atelier-psd-sim-'));
  try {
    await use(await openPanel(root, seed, check));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// Drive the renderer's PSD action. Only browser drawing, image decoding and IPC are fixtures.
async function capturePanel(background: ArrayBuffer, seed: number) {
  const dom = new JSDOM('<dialog></dialog>');
  const { window } = dom;
  const { document } = window;
  const dialog = document.querySelector('dialog')!;
  const bindings = { window, document, Option: window.Option, Image: class {
    naturalWidth = width;
    naturalHeight = height;
    async decode() {}
  } };
  const previous = Object.keys(bindings).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  try {
    Object.assign(globalThis, bindings);
    dialog.showModal = () => {};
    Object.defineProperty(document, 'fonts', { value: new window.EventTarget() });
    window.HTMLCanvasElement.prototype.getContext = (() => ({
      scale() {}, translate() {}, clearRect() {}, fillRect() {}, drawImage() {}, fillText() {}, strokeRect() {}, setLineDash() {},
      createLinearGradient: () => ({ addColorStop() {} }),
      getImageData: () => ({ data: new Uint8ClampedArray() }),
      measureText: () => ({ alphabeticBaseline: 0 }),
    })) as never;
    let captured: PanelPsdSnapshot | undefined;
    Object.assign(window, { panelPsd: { async request(request: PanelPsdRequest) {
      if (request.action === 'export') captured = request.snapshot;
      return { ok: true };
    } } });
    const labels: Record<string, string> = { 'brand.title': '한글 문구', 'brand.logo': '로고', 'brand.backgroundLayer': '배경 그림' };
    const images = [png(width, height, seed + 1), png(width, height, seed + 2), background];
    openBrandPanel(dialog, {
      targets: () => [{ id: 'back', label: 'back', sizeM, canApply: true }], selectedPanel: () => 'back',
      tr: key => labels[key] ?? key, measure: text => text.length * 10,
      canvasBlob: async () => new Blob([images.shift()!], { type: 'image/png' }),
      download() {}, apply: async () => false,
    })();
    const input = (name: string) => dialog.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
    input('title').value = original;
    input('titleFont').value = font;
    input('title').dispatchEvent(new window.Event('input', { bubbles: true }));
    const logo = input('logo');
    Object.defineProperty(logo, 'files', { value: [new File([background], 'logo.png')] });
    await logo.onchange!(new window.Event('change'));
    const button = dialog.querySelector<HTMLButtonElement>('[data-action="psd"]')!;
    assert(!button.disabled, 'PSD action disabled');
    await button.onclick!(new window.MouseEvent('click') as PointerEvent);
    assert(captured, 'brand panel did not request PSD export');
    return captured;
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    window.close();
  }
}

async function openPanel(root: string, seed: number, check: Check) {
  const source = join(root, 'original.png');
  const background = png(width, height, seed);
  const originalBytes = Buffer.from(background);
  await writeFile(source, originalBytes);
  const snapshot = await capturePanel(background, seed);
  const title = snapshot.layers[0];
  assert(title?.kind === 'text', 'missing panel title');
  check('panel title weight', title.weight, screenTitleWeight);
  check('panel print sheet', [snapshot.width, snapshot.height, snapshot.dpi], [width, height, screen.print.dpi]);
  const p = photoCraftPolicy;
  const fakeBinary = Buffer.from('PhotoCraft simulation executable marker');
  const hash = createHash('sha256').update(fakeBinary).digest('hex');
  const offline = join(root, 'engines', 'photocraft', p.version, 'offline');
  const binary = join(offline, 'photocraft-cli');
  await mkdir(offline, { recursive: true });
  const cache = createEngineCache(root, { zip: 'fixture.zip', zip_sha256: hash, executable: 'photocraft-cli', executable_sha256: hash });
  const destination = join(root, 'panel.psd');
  const state = { fontAvailable: true, fail: false, mismatch: false, wait: false, calls: 0, output: '', createdWeight: 400, started: () => {} };
  const run: PhotoCraftRun = async (exe, args, cwd, signal) => {
    assert(exe === binary, 'unexpected executable');
    state.calls++;
    if (args[0] === 'info') {
      assert(args[1] === '--detail' && args.length === 3, 'missing detail flag');
      const marker = await readFile(join(cwd, args[2]!), 'utf8');
      if (state.mismatch) return JSON.stringify({ width, height, layers: [...measuredLayers].reverse() });
      const textRuns = (content: string) => [{ len: Buffer.byteLength(content), style: { weight: state.createdWeight } }];
      const layers = marker === 'edited' ? [
        { ...measuredLayers[0]!, text: { text: original + edit, font, sizePt: 72, runs: textRuns(original + edit) } }, ...measuredLayers.slice(1),
      ] : marker === 'raster' ? [
        { name: '한글 문구', id: 4, kind: 'Pixel', bounds: [91, 113, 507, 69] }, ...measuredLayers.slice(1),
      ] : [
        { ...measuredLayers[0]!, text: { ...measuredLayers[0]!.text!, runs: textRuns(original) } }, ...measuredLayers.slice(1),
      ];
      assert(['panel', 'raster', 'edited'].includes(marker), 'info did not open the generated output');
      return JSON.stringify({ width, height, layers });
    }

    assert(args[0] === 'run' && args[1] === '--no-gpu', 'missing CPU flag');
    if (args.includes('type.fonts')) {
      assert(args[2] === '--new' && JSON.parse(args[3]!).width === width, 'invalid font probe');
      return JSON.stringify({ command: 'type.fonts', result: { families: state.fontAvailable ? [font] : [] } });
    }
    const output = join(cwd, args.at(-1)!);
    if (args[4] === 'type.insertText') {
      assert(await readFile(join(cwd, args[2]!), 'utf8') === 'panel', 'edit did not read the saved PSD');
      const params = JSON.parse(args[6]!);
      assert(params.layer === 4 && params.text === edit, 'invalid Type edit');
      await writeFile(output, 'edited');
      return JSON.stringify({ command: 'type.insertText', result: null });
    }
    assert(args.at(-2) === '--out', 'missing output option');
    assert((await readFile(join(cwd, args[2]!))).equals(originalBytes), 'wrong background snapshot');
    const commands = args.slice(3, -2);
    const steps = [];
    for (let i = 0; i < commands.length; i += 4) {
      assert(commands[i] === '--cmd' && commands[i + 2] === '--params', 'malformed command arguments');
      steps.push({ id: commands[i + 1], params: JSON.parse(commands[i + 3]!) });
    }
    const expected = [
      { id: 'image.imageSize', params: { width, height, resolution: screen.print.dpi } },
      { id: 'layer.renameLayer', params: { name: '배경 그림' } },
      { id: 'file.placeEmbedded', params: { path: 'layer-1.png', center, fit: false, smartObject: false } },
      { id: 'layer.renameLayer', params: { name: '로고' } },
    ];
    const tail = state.fontAvailable ? [
      { id: 'type.create', params: { name: '한글 문구', text: original, font, size: title.pt,
        color: title.color.slice(1).match(/../gu)!.map(channel => parseInt(channel, 16) / 255),
        x: title.baseline[0], y: title.baseline[1], align: title.alignment, weight: expectedTitleWeight } },
    ] : [
      { id: 'file.placeEmbedded', params: { path: 'layer-0.png', center, fit: false, smartObject: false } },
      { id: 'layer.renameLayer', params: { name: '한글 문구' } },
    ];
    assert(JSON.stringify(steps) === JSON.stringify([...expected, ...tail]), 'CLI plan differs from the panel snapshot');
    const created = steps.find(step => step.id === 'type.create')?.params as { weight?: unknown } | undefined;
    state.createdWeight = typeof created?.weight === 'number' ? created.weight : 400;
    state.output = output;
    await writeFile(output, state.fontAvailable ? 'panel' : 'raster');
    if (state.wait) {
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        state.started();
      });
    }
    if (state.fail) throw new Error('CLI failed after writing partial data');
    const receipts = state.fontAvailable ? measuredRun : [...measuredRun.slice(0, -1), measuredRun[2], measuredRun[3]];
    return receipts.map(record => JSON.stringify(record)).join('\n');
  };
  const engine = createPhotoCraft({ ...cache, run, platform: 'darwin', log(line) {
    check('log has no input or output paths', line.includes(root), false);
  } });
  const handler = createPanelPsdHandler({ cache, engine, savePath: () => destination, reveal: () => undefined });
  return {
    root, source, originalBytes, destination, binary, fakeBinary, state, run, probe: () => handler.handle({ action: 'probe' }),
    cancel: () => handler.handle({ action: 'cancel' }),
    exportPanel: () => handler.handle({ action: 'export', snapshot, name: 'panel.psd' }),
  };
}

const scenarios = [
  { id: 'ATELIER-PSD-EXPORT', title: 'Layered PSD round-trip and Korean Type edit', async check(check: Check, seed: number) {
    await withPanel(seed, check, async panel => {
      await writeFile(panel.binary, panel.fakeBinary);
      check('engine ready', await panel.probe(), { ok: true });
      check('export', await panel.exportPanel(), { ok: true, rasterized: false });
      const signal = new AbortController().signal;
      const layers = JSON.parse(await panel.run(panel.binary, ['info', '--detail', 'panel.psd'], panel.root, signal)).layers;
      check('reopened layers', layers.map(({ name, kind }: { name: string; kind: string }) => [name, kind]),
        [['한글 문구', 'Type'], ['로고', 'Pixel'], ['배경 그림', 'Pixel']]);
      check('title Type layer weight equals screen weight', layers[0].text.runs[0].style.weight, expectedTitleWeight);
      await panel.run(panel.binary, ['run', '--no-gpu', 'panel.psd', '--cmd', 'type.insertText',
        '--params', JSON.stringify({ layer: layers[0].id, text: edit }), '--out', 'edited.psd'], panel.root, signal);
      const edited = JSON.parse(await panel.run(panel.binary, ['info', '--detail', 'edited.psd'], panel.root, signal)).layers[0];
      check('reopened edit', [edited.kind, edited.text.text], ['Type', original + edit]);
    });
  } },
  { id: 'ATELIER-PSD-EXPORT-EDGES', title: 'Engine refusal, PNG recovery, raster text and safe cancellation', async check(check: Check, seed: number) {
    await withPanel(seed, check, async panel => {
      const missing = await panel.probe();
      check('missing engine', missing, { ok: false, code: 'engine-missing' });
      assert(!missing.ok, 'expected engine refusal');
      check('download and PNG offered', psdOffer(missing.code), { download: true, png: true });
      const fallback = join(panel.root, 'panel.png');
      await deliverPanelGraphic({ kind: 'gradient' }, async () => new Blob([Uint8Array.from(panel.originalBytes)]),
        async blob => writeFile(fallback, Buffer.from(await blob.arrayBuffer())));
      check('PNG exists', (await readFile(fallback)).equals(panel.originalBytes), true);
      await writeFile(panel.binary, 'corrupted');
      check('integrity refusal', await panel.exportPanel(), { ok: false, code: 'engine-integrity' });
      check('engine never executed', panel.state.calls, 0);

      await writeFile(panel.binary, panel.fakeBinary);
      panel.state.fontAvailable = false;
      check('raster export with notice', await panel.exportPanel(), { ok: true, rasterized: true });
      check('raster output', await readFile(panel.destination, 'utf8'), 'raster');
      await writeFile(panel.destination, 'existing PSD');
      panel.state.fail = true;
      check('process failure', await panel.exportPanel(), { ok: false, code: 'cli' });
      panel.state.fail = false;
      panel.state.mismatch = true;
      check('round-trip refusal', await panel.exportPanel(), { ok: false, code: 'verify' });
      panel.state.mismatch = false;
      check('existing file refusal', await panel.exportPanel(), { ok: false, code: 'save' });

      panel.state.wait = true;
      const started = new Promise<void>(resolve => { panel.state.started = resolve; });
      const exporting = panel.exportPanel();
      await started;
      await panel.cancel();
      check('cancel', await exporting, { ok: false, code: 'cancelled' });
      check('existing PSD unchanged', await readFile(panel.destination, 'utf8'), 'existing PSD');
      check('original unchanged', (await readFile(panel.source)).equals(panel.originalBytes), true);
      check('temporary output removed', (await readdir(panel.root)).some(name => name.startsWith('.psd-')), false);
    });
  } },
];

export const simWorldScenarios: readonly SimWorldScenario[] = scenarios.map(scene => ({
  id: scene.id,
  title: scene.title,
  async run(ctx) {
    const failures: string[] = [];
    await scene.check((name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }, ctx.seed);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
