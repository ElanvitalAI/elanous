import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import sharp from 'sharp';
import jsQR from '../../apps/pwa/node_modules/jsqr';

describe('screen join QR', () => {
  test('a camera reads the exact digits, screen kind and waiting identifier, never an address', async () => {
    const bundle = await Bun.build({ entrypoints: [join(import.meta.dir, '../../apps/stage-devices/tv/home/join-code.js')], target: 'browser', format: 'cjs' });
    expect(bundle.success).toBe(true);
    const dom = new JSDOM('', { runScripts: 'outside-only' });
    try {
      const api = dom.window.eval(`(function(){var module={exports:{}},exports=module.exports;${await bundle.outputs[0]!.text()};return module.exports})()` ) as { render(kind: string, digits: string, ref: string): SVGElement | null };
      for (const kind of ['lg', 'samsung']) {
        const svg = api.render(kind, '000012', '0123abcd'); expect(svg).not.toBeNull();
        const image = await sharp(Buffer.from(svg!.outerHTML)).resize(600, 600, { kernel: 'nearest' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const read = jsQR(new Uint8ClampedArray(image.data), image.info.width, image.info.height);
        expect(read?.data).toBe(`{"v":1,"kind":"${kind}","ref":"0123abcd","digits":"000012"}`);
        expect(api.render(kind, '000012', '0123abcd')?.outerHTML).toBe(svg!.outerHTML);
      }
      expect(api.render('lg', '', '0123abcd')).toBeNull();
      expect(api.render('lg', '1234567', '0123abcd')).toBeNull();
      expect(api.render('lg', '123456', '')).toBeNull();
      expect(api.render('unknown', '123456', '0123abcd')).toBeNull();
    } finally { dom.window.close(); }
  });
});
