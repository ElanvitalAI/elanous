import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { defaultBrandKit, readBrandKit, writeBrandKit } from '../../../../apps/desktop/src/booth-studio/brand-kit.js';
import { boothScene, initialStudioState, studioReducer } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import {
  backgroundStatusKey, deliverPanelGraphic, generatePanelBackground, layoutGraphic, previewSize, printPngDensity,
} from '../../../../apps/desktop/src/booth-studio/panel-graphic.js';
import { crc32 } from '../../../llm/bedrock-eventstream.js';
import type { SimWorldScenario } from '../types.js';

const kit = { ...defaultBrandKit(), logoPath: 'nurion.svg', primary: '#F76A29', secondary: '#325D9E',
  titleFont: 'Nurion Display', bodyFont: 'Nurion Body' };
const copy = { title: '봄, 집이 숨 쉬다', subtitle: '', body: '' };
const measure = (text: string, font: string) => Array.from(text).length * Number(font.match(/(\d+)px/u)?.[1]);
const probe = { available: () => true, supportsHangul: () => true };
type Check = (name: string, actual: unknown, expected: unknown) => void;

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const payload = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(payload));
  return Buffer.concat([length, payload, crc]);
}

// A headless substitute for the canvas encoder. A real PNG lets the scene inspect
// the saved IHDR and physical density, while canvas typography is covered by the layout checks.
function fixturePng(width: number, height: number): Buffer<ArrayBuffer> {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 1; // one-bit grayscale rows, one filter byte per scanline
  const rows = Buffer.alloc((1 + Math.ceil(width / 8)) * height);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0))]);
}

const scenarios = [
  { id: 'PAVILION-BRAND-PANEL', title: 'Brand kit, local Hangul, booth assignment and print PNG',
    async check(check: Check, folder: string, seed: number) {
      const logo = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12"><circle cx="6" cy="6" r="6"/></svg>';
      const kitFile = join(folder, 'brand-kit.json');
      await writeFile(join(folder, kit.logoPath), logo);
      await writeFile(kitFile, writeBrandKit(kit));
      const saved = await readFile(kitFile, 'utf8');
      const loaded = readBrandKit(saved);
      check('logo path only', [loaded.logoPath, saved.includes('<svg')], ['nurion.svg', false]);
      check('logo file in project', await readFile(join(folder, loaded.logoPath!), 'utf8'), logo);

      const initial = initialStudioState();
      const state = { ...initial, dims: { ...initial.dims, widthM: 3.06, heightM: 2.4 } };
      const panels = boothScene(state.dims).panels;
      const back = panels.find(panel => panel.kind === 'back')!;
      const fascia = panels.find(panel => panel.kind === 'fascia')!;
      const layout = layoutGraphic(back.size, loaded, copy, measure, probe);
      const board = layoutGraphic(fascia.size, loaded, copy, measure, probe);
      check('booth geometry in trim mm', [layout.print.trimMm, board.print.trimMm], [[2960, 2400], [2960, 300]]);
      check('logo has its own layer', Boolean(layout.logo), true);
      check('Hangul stays in local brand font', layout.layers.map(({ layout }) => [layout.lines.map(line => line.text), layout.font.includes('Nurion Display')]),
        [[['봄, 집이 숨 쉬다'], true]]);

      const calls: Array<{ prompt: string; size: readonly [number, number] }> = [];
      const fakeEngine = async (prompt: string, size: readonly [number, number]) => {
        calls.push({ prompt, size });
        return new Blob([fixturePng(seed, seed)], { type: 'image/png' });
      };
      const background = await generatePanelBackground(loaded, previewSize(layout.print.sheetMm), fakeEngine);
      const fasciaBackground = await generatePanelBackground(loaded, previewSize(board.print.sheetMm), fakeEngine);
      check('both backgrounds use the seam', [background.kind, fasciaBackground.kind, calls.map(call => call.size)], ['image', 'image', [[960, 779], [960, 99]]]);
      check('background prompt excludes copy, font and logo path', calls.map(({ prompt }) => [
        prompt.includes(copy.title), prompt.includes(kit.titleFont), prompt.includes(kit.logoPath), prompt.includes('#F76A29'),
      ]), [[false, false, false, true], [false, false, false, true]]);

      let assigned = state;
      await deliverPanelGraphic(background, async () => new Blob([fixturePng(layout.width, layout.height)], { type: 'image/png' }), png => {
        if (!png.size) return;
        assigned = studioReducer(assigned, { type: 'add-asset', asset: { id: 'nurion', name: 'nurion.png', widthPx: layout.width, heightPx: layout.height } });
        assigned = studioReducer(assigned, { type: 'assign', panelId: back.id, assetId: 'nurion' });
      });
      check('assigned through booth reducer', [assigned.panels[back.id].assetId, assigned.selectedPanel], ['nurion', 'back']);
      const output = join(folder, 'panel-print.png');
      await deliverPanelGraphic(background, async () => new Blob([printPngDensity(fixturePng(...layout.print.sheetPx), layout.print.dpi)], { type: 'image/png' }),
        async png => writeFile(output, new Uint8Array(await png.arrayBuffer())));
      const png = await readFile(output);
      check('PNG IHDR and pHYs under print bleed policy', [png.readUInt32BE(16), png.readUInt32BE(20), png.toString('ascii', 37, 41), png.readUInt32BE(41), png.readUInt32BE(45), png[49]],
        [11677, 9472, 'pHYs', 3937, 3937, 1]);
    },
  },
  { id: 'PAVILION-BRAND-PANEL-EDGES', title: 'Font fallback, copy overflow and honest image failure',
    async check(check: Check, folder: string, seed: number) {
      const draft = { ...copy, body: '긴문구'.repeat(100 + seed) };
      const plan = layoutGraphic([2.96, 0.3], kit, draft, measure, {
        available: font => font !== kit.titleFont,
        supportsHangul: font => font !== kit.bodyFont,
      });
      check('fallback, shrink and overflow warnings', plan.notices, ['fallbackFont', 'shrink', 'overflow']);
      check('no missing or unsupported brand font in layers', plan.layers.map(layer => layer.layout.font.includes('Nurion')), [false, false]);
      check('no engine shows an honest local background', backgroundStatusKey(await generatePanelBackground(kit, [960, 779])), 'brand.source.gradient');
      const failure = await generatePanelBackground(kit, [960, 779], async () => { throw new Error('fixture rejects'); });
      const failed = await deliverPanelGraphic(failure, async () => new Blob(['unexpected']), async png => {
        await writeFile(join(folder, 'unexpected.png'), new Uint8Array(await png.arrayBuffer()));
      });
      check('failure reported in Korean', t('ko', backgroundStatusKey(failure)), '배경 생성 실패 · 출력 중지');
      check('failed engine produces no success and no output', [failed, await readdir(folder)], [false, []]);
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = scenarios.map(scene => ({
  id: scene.id,
  title: scene.title,
  async run(ctx) {
    const folder = await mkdtemp(join(tmpdir(), 'brand-panel-'));
    const failures: string[] = [];
    try {
      await scene.check((name, actual, expected) => {
        ctx.recorder.event('desktop.check', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
        }
      }, folder, ctx.seed);
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
}));
