import { applyRender, planRender, type PhotoCanvas2D } from '../../../../apps/desktop/src/booth-studio/photo-render.js';
import type { SimWorldScenario } from '../types.js';

type Image = { data: Uint8ClampedArray };
const width = 18, height = 14;

function surface() {
  const image: Image = { data: new Uint8ClampedArray(width * height * 4) };
  const ctx: PhotoCanvas2D<Image> = {
    filter: 'none', fillStyle: '', font: '', textAlign: 'left',
    save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, fillRect() {}, fillText() {},
    measureText() { return { width: 0 }; },
    drawImage(source) { image.data.set(source.data); },
    getImageData(x, y, w, h) {
      if (w === width && h === height) return { data: image.data.slice() };
      const i = (y * width + x) * 4;
      return { data: image.data.slice(i, i + 4) };
    },
    putImageData(pixels) { image.data.set(pixels.data); },
  };
  return { image, ctx };
}

function buildMugImage(): Image {
  const original: Image = { data: new Uint8ClampedArray(width * height * 4) };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inBody = x >= 2 && x <= 10 && y >= 2 && y <= 11;
      const inOffWhiteLabel = x >= 4 && x <= 8 && y >= 4 && y <= 5;
      const inWhiteLabel = x >= 4 && x <= 8 && y >= 7 && y <= 9;
      const isLabelText = x === 6 && y === 8;
      const inHandle = ((y === 3 || y === 10) && x >= 11 && x <= 15) || (x === 15 && y >= 3 && y <= 10);
      let rgba: [number, number, number, number] = [255, 255, 255, 255];
      if (inOffWhiteLabel) rgba = [244, 244, 244, 255];
      else if (inWhiteLabel && !isLabelText) rgba = [255, 255, 255, 255];
      else if (inBody || inHandle) rgba = [30, 50, 70, 255];
      original.data.set(rgba, (y * width + x) * 4);
    }
  }
  return original;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-56167-SEEN',
  title: 'Erase enclosed mug handle hole while keeping white labels on the mug',
  async run(ctx) {
    const output = surface();
    const report = await applyRender(
      output.ctx,
      { original: buildMugImage(), createSurface: surface },
      planRender({ width, height }, [{ id: 'layer.removeBackground' }]),
    );
    const alpha = (x: number, y: number) => output.image.data[(y * width + x) * 4 + 3];
    const checks = [
      ['report ok', [report.ok, report.skipped], [true, []]],
      ['outer background cleared', alpha(0, 0), 0],
      ['handle hole cleared', [alpha(11, 4), alpha(12, 6), alpha(14, 9)], [0, 0, 0]],
      ['off-white label kept', [alpha(4, 4), alpha(6, 5), alpha(8, 5)], [255, 255, 255]],
      ['white label with text kept', [alpha(4, 7), alpha(6, 8), alpha(8, 9)], [255, 255, 255]],
      ['mug body and handle kept', [alpha(2, 2), alpha(15, 6)], [255, 255]],
    ] as const;
    const failures: string[] = [];
    for (const [name, actual, wanted] of checks) {
      ctx.recorder.event('photo.check', { name, actual, expected: wanted });
      if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
        failures.push(`${name}: expected ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`);
      }
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
