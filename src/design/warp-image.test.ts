import { expect, test } from 'bun:test';
import sharp from 'sharp';
import { sharpBlendMode, warpImageToQuad } from './warp-image.js';
import type { DesignQuad } from './perspective-quad.js';

test('warps a non-rectangular image and retains opacity and blend', async () => {
  const image = await sharp({ create: { width: 4, height: 4, channels: 4, background: '#ff0000' } }).png().toBuffer();
  const quad: DesignQuad = [{ x: 2, y: 0 }, { x: 8, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  const warped = await warpImageToQuad(sharp, `data:image/png;base64,${image.toString('base64')}`, quad, { opacity: 0.5, blend: 'screen' });
  expect(warped).not.toBeNull();
  if (!warped) throw new Error('expected a warped image');
  expect([warped.left, warped.top, warped.width, warped.height, warped.blend]).toEqual([0, 0, 10, 10, 'screen']);
  expect(sharpBlendMode(warped.blend)).toBe('screen');
  const pixels = await sharp(warped.png).raw().toBuffer();
  expect([...pixels.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
  const center = (5 * 10 + 5) * 4;
  expect([...pixels.subarray(center, center + 4)]).toEqual([255, 0, 0, 128]);
});

test('refuses non-image data and a degenerate quadrilateral', async () => {
  const image = await sharp({ create: { width: 4, height: 4, channels: 4, background: '#ff0000' } }).png().toBuffer();
  const quad: DesignQuad = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }];
  expect(await warpImageToQuad(sharp, 'not an image', quad)).toBeNull();
  expect(await warpImageToQuad(sharp, `data:image/png;base64,${image.toString('base64')}`, quad)).toBeNull();
});
